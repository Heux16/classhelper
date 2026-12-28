from __future__ import annotations

from datetime import timedelta
from typing import Any
from urllib.parse import urlencode

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.database import ensure_utc, utcnow
from app.models import OAuthToken
from app.security import TokenCipher

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"

CLASSROOM_SCOPES = [
    "openid",
    "email",
    "profile",
    "https://www.googleapis.com/auth/classroom.courses.readonly",
    "https://www.googleapis.com/auth/classroom.coursework.me.readonly",
    "https://www.googleapis.com/auth/classroom.announcements.readonly",
    "https://www.googleapis.com/auth/classroom.courseworkmaterials.readonly",
    "https://www.googleapis.com/auth/gmail.readonly",
]


def has_gmail_scope(token_row: OAuthToken | None, settings: Settings) -> bool:
    if settings.google_adapter == "mock":
        return True
    if token_row is None:
        return False
    return "gmail.readonly" in (token_row.scope or "")


def validate_email_domain(email: str, allowed_suffix: str) -> bool:
    cleaned_email = email.strip().lower()
    if "@" not in cleaned_email:
        return False
    cleaned_suffix = allowed_suffix.strip().lower()
    if not cleaned_suffix:
        return True
    _, domain = cleaned_email.rsplit("@", 1)
    bare_suffix = cleaned_suffix.lstrip(".")
    return domain == bare_suffix or domain.endswith(f".{bare_suffix}")


def build_authorization_url(settings: Settings, state: str) -> str:
    params = {
        "client_id": settings.google_oauth_client_id,
        "redirect_uri": settings.google_oauth_redirect_uri,
        "response_type": "code",
        "scope": " ".join(CLASSROOM_SCOPES),
        "access_type": "offline",
        "include_granted_scopes": "true",
        "prompt": "consent",
        "state": state,
    }
    return f"{GOOGLE_AUTH_URL}?{urlencode(params)}"


async def exchange_code_for_tokens(settings: Settings, code: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=20.0) as client:
        response = await client.post(
            GOOGLE_TOKEN_URL,
            data={
                "code": code,
                "client_id": settings.google_oauth_client_id,
                "client_secret": settings.google_oauth_client_secret,
                "redirect_uri": settings.google_oauth_redirect_uri,
                "grant_type": "authorization_code",
            },
        )
        response.raise_for_status()
        return response.json()


async def refresh_access_token(settings: Settings, refresh_token: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=20.0) as client:
        response = await client.post(
            GOOGLE_TOKEN_URL,
            data={
                "client_id": settings.google_oauth_client_id,
                "client_secret": settings.google_oauth_client_secret,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            },
        )
        response.raise_for_status()
        return response.json()


async def fetch_userinfo(access_token: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=20.0) as client:
        response = await client.get(
            GOOGLE_USERINFO_URL,
            headers={"Authorization": f"Bearer {access_token}"},
        )
        response.raise_for_status()
        return response.json()


async def get_valid_access_token(
    session: AsyncSession,
    settings: Settings,
    user_id: int,
) -> str:
    if settings.google_adapter == "mock":
        return "mock-access-token"

    stmt = select(OAuthToken).where(OAuthToken.user_id == user_id)
    token_row = (await session.execute(stmt)).scalar_one_or_none()
    if token_row is None:
        raise RuntimeError("No Google OAuth token found for user; please sign in again.")

    cipher = TokenCipher(settings.oauth_token_encryption_keys)
    now = utcnow()
    expires_at = ensure_utc(token_row.expires_at)

    if expires_at is not None and expires_at > now + timedelta(minutes=5):
        return cipher.decrypt(token_row.access_token_enc)

    if not token_row.refresh_token_enc:
        # If no refresh token is stored yet, fall back to current token if not strictly expired
        if expires_at is not None and expires_at > now:
            return cipher.decrypt(token_row.access_token_enc)
        raise RuntimeError("Google OAuth session expired without refresh token; please sign in again.")

    refresh_token = cipher.decrypt(token_row.refresh_token_enc)
    refreshed = await refresh_access_token(settings, refresh_token)
    new_access = refreshed["access_token"]
    expires_in = int(refreshed.get("expires_in", 3600))

    token_row.access_token_enc = cipher.encrypt(new_access)
    if refreshed.get("refresh_token"):
        token_row.refresh_token_enc = cipher.encrypt(refreshed["refresh_token"])
    if refreshed.get("scope"):
        token_row.scope = refreshed["scope"]
    token_row.expires_at = now + timedelta(seconds=expires_in)
    await session.commit()
    return new_access
