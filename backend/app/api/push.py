from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_settings, get_current_user, get_db_session
from app.config import Settings
from app.models import MobilePushToken, PushSubscription, User
from app.services.daily_push_service import send_daily_push_now
from app.services.push_service import is_push_configured, send_push_to_user

router = APIRouter(prefix="/api/v1/push", tags=["push"])


class PushKeys(BaseModel):
    p256dh: str
    auth: str


class PushSubscribeRequest(BaseModel):
    endpoint: str
    keys: PushKeys


class PushUnsubscribeRequest(BaseModel):
    endpoint: str | None = None


class DailyPushSendRequest(BaseModel):
    kind: Literal["morning_brief", "attendance_nudge"]


class MobilePushRegisterRequest(BaseModel):
    token: str
    platform: Literal["android", "ios"] = "android"
    device_name: str | None = None


class MobilePushUnregisterRequest(BaseModel):
    token: str | None = None


@router.get("/vapid-public-key")
async def get_vapid_public_key(
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    return {
        "publicKey": settings.vapid_public_key,
        "configured": is_push_configured(settings),
    }


@router.get("/status")
async def get_push_status(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    count_stmt = select(func.count(PushSubscription.id)).where(
        PushSubscription.user_id == user.id
    )
    count = int((await session.execute(count_stmt)).scalar_one() or 0)
    mob_stmt = select(func.count(MobilePushToken.id)).where(
        MobilePushToken.user_id == user.id
    )
    mobile_count = int((await session.execute(mob_stmt)).scalar_one() or 0)
    return {
        "configured": is_push_configured(settings) or mobile_count > 0,
        "subscription_count": count,
        "mobile_token_count": mobile_count,
    }


@router.post("/mobile/register")
async def register_mobile_push(
    payload: MobilePushRegisterRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    token = payload.token.strip()
    if not token or len(token) > 255:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Valid mobile push token is required",
        )

    stmt = select(MobilePushToken).where(
        MobilePushToken.user_id == user.id,
        MobilePushToken.token == token,
    )
    existing = (await session.execute(stmt)).scalar_one_or_none()
    device_name = payload.device_name.strip()[:255] if payload.device_name else None
    if existing is None:
        session.add(
            MobilePushToken(
                user_id=user.id,
                token=token,
                platform=payload.platform,
                device_name=device_name,
            )
        )
    else:
        existing.platform = payload.platform
        if device_name is not None:
            existing.device_name = device_name
    await session.commit()

    mob_count = int(
        (
            await session.execute(
                select(func.count(MobilePushToken.id)).where(MobilePushToken.user_id == user.id)
            )
        ).scalar_one()
        or 0
    )
    return {"ok": True, "mobile_token_count": mob_count}


@router.post("/mobile/unregister")
async def unregister_mobile_push(
    payload: MobilePushUnregisterRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    stmt = select(MobilePushToken).where(MobilePushToken.user_id == user.id)
    if payload.token:
        stmt = stmt.where(MobilePushToken.token == payload.token.strip())
    rows = (await session.execute(stmt)).scalars().all()
    for row in rows:
        await session.delete(row)
    await session.commit()

    mob_count = int(
        (
            await session.execute(
                select(func.count(MobilePushToken.id)).where(MobilePushToken.user_id == user.id)
            )
        ).scalar_one()
        or 0
    )
    return {"ok": True, "mobile_token_count": mob_count}


@router.post("/subscribe")
async def subscribe_push(
    payload: PushSubscribeRequest,
    request: Request,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    endpoint = payload.endpoint.strip()
    if not endpoint:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Push subscription endpoint is required",
        )

    stmt = select(PushSubscription).where(
        PushSubscription.user_id == user.id,
        PushSubscription.endpoint == endpoint,
    )
    existing = (await session.execute(stmt)).scalar_one_or_none()
    user_agent = request.headers.get("user-agent")
    if existing is None:
        existing = PushSubscription(
            user_id=user.id,
            endpoint=endpoint,
            p256dh=payload.keys.p256dh,
            auth=payload.keys.auth,
            user_agent=user_agent[:512] if user_agent else None,
        )
        session.add(existing)
    else:
        existing.p256dh = payload.keys.p256dh
        existing.auth = payload.keys.auth
        existing.user_agent = user_agent[:512] if user_agent else existing.user_agent

    await session.commit()

    count_stmt = select(func.count(PushSubscription.id)).where(
        PushSubscription.user_id == user.id
    )
    count = int((await session.execute(count_stmt)).scalar_one() or 0)
    return {"ok": True, "subscription_count": count}


@router.post("/unsubscribe")
async def unsubscribe_push(
    payload: PushUnsubscribeRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    stmt = select(PushSubscription).where(PushSubscription.user_id == user.id)
    if payload.endpoint:
        stmt = stmt.where(PushSubscription.endpoint == payload.endpoint.strip())

    rows = (await session.execute(stmt)).scalars().all()
    for row in rows:
        await session.delete(row)
    await session.commit()

    count_stmt = select(func.count(PushSubscription.id)).where(
        PushSubscription.user_id == user.id
    )
    count = int((await session.execute(count_stmt)).scalar_one() or 0)
    return {"ok": True, "subscription_count": count}


@router.post("/test")
async def send_test_push(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    mob_count = int(
        (
            await session.execute(
                select(func.count(MobilePushToken.id)).where(MobilePushToken.user_id == user.id)
            )
        ).scalar_one()
        or 0
    )
    if not is_push_configured(settings) and mob_count == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="VAPID keys are not configured on the server",
        )

    errors: list[str] = []
    delivered, failed = await send_push_to_user(
        session,
        settings,
        user.id,
        {
            "title": "ClassHelper alerts active",
            "body": "You will receive alerts for new Classroom posts, attendance nudges, and deadlines.",
            "url": "/",
            "tag": "classhelper-test",
            "kind": "test",
        },
        errors_out=errors,
    )
    return {
        "delivered": delivered,
        "failed": failed,
        "detail": errors[0] if errors else None,
    }


@router.post("/daily/send-now")
async def send_daily_push_manual(
    payload: DailyPushSendRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    return await send_daily_push_now(session, settings, user, payload.kind)
