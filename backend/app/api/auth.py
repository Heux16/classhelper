from __future__ import annotations

import asyncio
import logging
from datetime import timedelta
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_settings, get_current_user, get_db_session
from app.api.notifications import scoped_unread_count
from app.api.preferences import resolve_semester_filter
from app.config import Settings
from app.database import async_session_factory, ensure_utc, utcnow
from app.models import DEFAULT_SEMESTERS, OAuthToken, User, UserPreference
from app.security import (
    OAUTH_STATE_COOKIE_NAME,
    SessionManager,
    TokenCipher,
    clear_oauth_state_cookie,
    clear_session_cookie,
    set_oauth_state_cookie,
    set_session_cookie,
)
from app.services.classroom_client import get_classroom_client
from app.services.gmail_client import get_gmail_client
from app.services.gmail_sync_service import sync_user_gmail
from app.services.google_auth import (
    build_authorization_url,
    exchange_code_for_tokens,
    fetch_userinfo,
    has_gmail_scope,
    validate_email_domain,
)
from app.services.sync_service import sync_user_classroom

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


ALLOWED_MOBILE_REDIRECT_PREFIXES = ("classhelper://", "exp://", "exps://")


def _normalize_mobile_redirect(client: str | None, redirect_uri: str | None) -> str | None:
    if redirect_uri:
        candidate = redirect_uri.strip()
        if any(candidate.startswith(prefix) for prefix in ALLOWED_MOBILE_REDIRECT_PREFIXES):
            return candidate
    if client == "mobile":
        return "classhelper://auth/callback"
    return None


def _frontend_error_redirect(
    settings: Settings,
    error_code: str,
    *,
    mobile_redirect: str | None = None,
    **extra: str,
) -> RedirectResponse:
    params = {"auth_error": error_code}
    for key, val in extra.items():
        if val:
            params[key] = val
    if mobile_redirect:
        sep = "&" if "?" in mobile_redirect else "?"
        target = f"{mobile_redirect}{sep}{urlencode(params)}"
    else:
        target = f"{settings.app_base_url}/?{urlencode(params)}"
    resp = RedirectResponse(url=target, status_code=302)
    clear_oauth_state_cookie(resp, settings)
    return resp


async def _background_initial_sync(
    session_factory,
    settings: Settings,
    user_id: int,
    classroom_client=None,
    gmail_client=None,
) -> None:
    try:
        async with session_factory() as session:
            user = await session.get(User, user_id)
            if user is None:
                return
            await sync_user_classroom(
                session,
                settings,
                user,
                client=classroom_client or get_classroom_client(settings),
            )
            try:
                await sync_user_gmail(
                    session,
                    settings,
                    user,
                    gmail_client=gmail_client or get_gmail_client(settings),
                )
            except Exception:
                logger.warning("Background post-login Gmail sync skipped for user_id=%s", user_id)
    except Exception:
        logger.exception("Background post-login sync failed for user_id=%s", user_id)


@router.get("/google/login")
async def google_login(
    request: Request,
    client: str | None = None,
    redirect_uri: str | None = None,
    settings: Settings = Depends(get_app_settings),
) -> RedirectResponse:
    mgr = SessionManager(settings.session_secret)
    mobile_redirect = _normalize_mobile_redirect(client, redirect_uri)
    extra = {"client": "mobile", "mobile_redirect": mobile_redirect} if mobile_redirect else None
    nonce, signed_state = mgr.create_oauth_state(extra=extra)

    if settings.google_adapter == "mock":
        redirect_url = f"{settings.api_base_url}/api/v1/auth/callback?{urlencode({'code': 'mock-code', 'state': nonce})}"
    else:
        redirect_url = build_authorization_url(settings, nonce)

    response = RedirectResponse(url=redirect_url, status_code=302)
    set_oauth_state_cookie(response, signed_state, settings)
    return response


@router.get("/callback")
async def google_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> RedirectResponse:
    cookie_state = request.cookies.get(OAUTH_STATE_COOKIE_NAME)
    mgr = SessionManager(settings.session_secret)
    state_data = mgr.verify_oauth_state(cookie_state, state)
    mobile_redirect = (
        state_data.get("mobile_redirect")
        if isinstance(state_data, dict) and isinstance(state_data.get("mobile_redirect"), str)
        else None
    )

    if error:
        return _frontend_error_redirect(
            settings, "oauth_denied", mobile_redirect=mobile_redirect, detail=error
        )

    if not state_data:
        return _frontend_error_redirect(settings, "invalid_state")

    if not code:
        return _frontend_error_redirect(
            settings, "missing_code", mobile_redirect=mobile_redirect
        )

    try:
        if settings.google_adapter == "mock" and code == "mock-code":
            token_data = {
                "access_token": "mock-access-token",
                "refresh_token": "mock-refresh-token",
                "expires_in": 3600,
                "scope": "openid email profile https://www.googleapis.com/auth/gmail.readonly",
            }
            userinfo = {
                "sub": "mock-google-sub-001",
                "email": f"demo.student@campus{settings.allowed_email_suffix or '.edu.in'}",
                "name": "Demo Student",
                "picture": None,
            }
        else:
            token_data = await exchange_code_for_tokens(settings, code)
            userinfo = await fetch_userinfo(token_data["access_token"])
    except Exception:
        logger.exception("Failed to exchange Google OAuth code")
        return _frontend_error_redirect(
            settings, "oauth_exchange_failed", mobile_redirect=mobile_redirect
        )

    email = str(userinfo.get("email") or "").strip().lower()
    google_sub = str(userinfo.get("sub") or "").strip()
    if not email or not google_sub:
        return _frontend_error_redirect(
            settings, "missing_profile", mobile_redirect=mobile_redirect
        )

    if not validate_email_domain(email, settings.allowed_email_suffix):
        return _frontend_error_redirect(
            settings,
            "domain_not_allowed",
            mobile_redirect=mobile_redirect,
            allowed=settings.allowed_email_suffix,
            email=email,
        )

    user_stmt = select(User).where((User.google_sub == google_sub) | (User.email == email))
    user = (await session.execute(user_stmt)).scalar_one_or_none()
    if user is None:
        user = User(
            google_sub=google_sub,
            email=email,
            name=userinfo.get("name") or email.split("@", 1)[0],
            picture_url=userinfo.get("picture"),
        )
        session.add(user)
        await session.flush()
    else:
        user.google_sub = google_sub
        user.email = email
        user.name = userinfo.get("name") or user.name
        user.picture_url = userinfo.get("picture") or user.picture_url

    cipher = TokenCipher(settings.oauth_token_encryption_keys)
    expires_in = int(token_data.get("expires_in", 3600))
    expires_at = utcnow() + timedelta(seconds=expires_in)
    access_enc = cipher.encrypt(token_data["access_token"])
    refresh_raw = token_data.get("refresh_token")
    refresh_enc = cipher.encrypt(refresh_raw) if refresh_raw else None

    token_stmt = select(OAuthToken).where(OAuthToken.user_id == user.id)
    token_row = (await session.execute(token_stmt)).scalar_one_or_none()
    if token_row is None:
        token_row = OAuthToken(
            user_id=user.id,
            access_token_enc=access_enc,
            refresh_token_enc=refresh_enc,
            expires_at=expires_at,
            scope=token_data.get("scope", ""),
        )
        session.add(token_row)
    else:
        token_row.access_token_enc = access_enc
        if refresh_enc is not None:
            token_row.refresh_token_enc = refresh_enc
        token_row.expires_at = expires_at
        token_row.scope = token_data.get("scope") or token_row.scope

    pref_stmt = select(UserPreference).where(UserPreference.user_id == user.id)
    if (await session.execute(pref_stmt)).scalar_one_or_none() is None:
        session.add(
            UserPreference(
                user_id=user.id,
                reminder_hours_json=[24, 2],
                sync_interval_minutes=settings.poll_interval_classroom_min,
                semesters_json=list(DEFAULT_SEMESTERS),
            )
        )

    await session.commit()

    session_token = mgr.sign_session(user.id)
    if mobile_redirect:
        sep = "&" if "?" in mobile_redirect else "?"
        response = RedirectResponse(
            url=f"{mobile_redirect}{sep}{urlencode({'token': session_token})}",
            status_code=302,
        )
        clear_oauth_state_cookie(response, settings)
    else:
        response = RedirectResponse(url=f"{settings.app_base_url}/", status_code=302)
        set_session_cookie(response, session_token, settings)
        clear_oauth_state_cookie(response, settings)

    factory = getattr(request.app.state, "session_factory", None) or async_session_factory
    custom_client = getattr(request.app.state, "classroom_client", None)
    custom_gmail = getattr(request.app.state, "gmail_client", None)
    if getattr(request.app.state, "run_post_login_sync", True):
        asyncio.create_task(
            _background_initial_sync(
                factory,
                settings,
                user.id,
                classroom_client=custom_client,
                gmail_client=custom_gmail,
            )
        )

    return response


@router.get("/me")
async def get_me(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, object]:
    mode, target_sem = await resolve_semester_filter(session, user.id, "current")
    unread_count = await scoped_unread_count(session, user.id, mode, target_sem)
    token_row = (
        await session.execute(select(OAuthToken).where(OAuthToken.user_id == user.id))
    ).scalar_one_or_none()
    last_synced = ensure_utc(user.last_synced_at)

    return {
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "picture_url": user.picture_url,
        "initial_sync_completed": user.initial_sync_completed,
        "last_synced_at": last_synced.isoformat() if last_synced else None,
        "last_sync_error": user.last_sync_error,
        "unread_count": unread_count,
        "allowed_email_suffix": settings.allowed_email_suffix,
        "gmail_connected": has_gmail_scope(token_row, settings),
    }


@router.post("/logout")
async def logout(settings: Settings = Depends(get_app_settings)) -> JSONResponse:
    response = JSONResponse({"ok": True})
    clear_session_cookie(response, settings)
    return response
