from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_settings, get_current_user, get_db_session
from app.config import Settings
from app.models import PushSubscription, User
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
    return {
        "configured": is_push_configured(settings),
        "subscription_count": count,
    }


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
    if not is_push_configured(settings):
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
            "body": "You will receive browser alerts for new Classroom posts and deadlines.",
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
