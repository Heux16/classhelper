from __future__ import annotations

import asyncio
import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse
from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_db_session
from app.api.preferences import resolve_semester_filter
from app.database import ensure_utc
from app.models import Course, Notification, User
from app.services.event_bus import event_bus

router = APIRouter(prefix="/api/v1/notifications", tags=["notifications"])


def _serialize_notif_row(notif: Notification, course: Course | None) -> dict[str, Any]:
    created_at = ensure_utc(notif.created_at)
    return {
        "id": notif.id,
        "course_id": notif.course_id,
        "course_name": course.name if course else None,
        "course_color_index": course.color_index if course else None,
        "course_semester": course.semester if course else None,
        "kind": notif.kind,
        "title": notif.title,
        "body": notif.body,
        "target_url": notif.target_url,
        "entity_type": notif.entity_type,
        "entity_id": notif.entity_id,
        "is_read": notif.is_read,
        "created_at": created_at.isoformat() if created_at else None,
    }


def apply_notification_semester_filter(stmt, mode: str, target_semester: str | None):
    if mode == "uncategorized":
        return stmt.where(
            or_(
                Notification.course_id.is_(None),
                and_(Course.is_removed.is_(False), Course.semester.is_(None)),
            )
        )
    if mode == "match":
        return stmt.where(
            or_(
                Notification.course_id.is_(None),
                and_(Course.is_removed.is_(False), Course.semester == target_semester),
            )
        )
    return stmt.where(or_(Notification.course_id.is_(None), Course.is_removed.is_(False)))


async def scoped_unread_count(
    session: AsyncSession,
    user_id: int,
    mode: str,
    target_semester: str | None,
) -> int:
    stmt = (
        select(func.count(Notification.id))
        .outerjoin(Course, Notification.course_id == Course.id)
        .where(
            Notification.user_id == user_id,
            Notification.is_read.is_(False),
        )
    )
    stmt = apply_notification_semester_filter(stmt, mode, target_semester)
    return int((await session.execute(stmt)).scalar_one() or 0)


@router.get("")
async def list_notifications(
    unread_only: bool = False,
    kind: str | None = None,
    semester: str | None = None,
    limit: int = Query(50, ge=1, le=200),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    mode, target_sem = await resolve_semester_filter(session, user.id, semester)
    stmt = (
        select(Notification, Course)
        .outerjoin(Course, Notification.course_id == Course.id)
        .where(Notification.user_id == user.id)
    )
    stmt = apply_notification_semester_filter(stmt, mode, target_sem)
    if unread_only:
        stmt = stmt.where(Notification.is_read.is_(False))
    if kind:
        kinds = [k.strip() for k in kind.split(",") if k.strip()]
        if kinds:
            stmt = stmt.where(Notification.kind.in_(kinds))

    stmt = stmt.order_by(Notification.created_at.desc(), Notification.id.desc()).limit(limit)
    rows = (await session.execute(stmt)).all()
    unread = await scoped_unread_count(session, user.id, mode, target_sem)

    return {
        "items": [_serialize_notif_row(notif, course) for notif, course in rows],
        "unread_count": unread,
    }


@router.post("/{notification_id}/read")
async def mark_notification_read(
    notification_id: int,
    semester: str | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    stmt = (
        select(Notification, Course)
        .outerjoin(Course, Notification.course_id == Course.id)
        .where(Notification.id == notification_id, Notification.user_id == user.id)
    )
    row = (await session.execute(stmt)).first()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification not found")

    notif, course = row
    if not notif.is_read:
        notif.is_read = True
        await session.commit()

    mode, target_sem = await resolve_semester_filter(session, user.id, semester)
    unread = await scoped_unread_count(session, user.id, mode, target_sem)
    return {
        "item": _serialize_notif_row(notif, course),
        "unread_count": unread,
    }


@router.post("/read-all")
async def mark_all_notifications_read(
    semester: str | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    mode, target_sem = await resolve_semester_filter(session, user.id, semester)

    if mode == "all":
        stmt = (
            update(Notification)
            .where(Notification.user_id == user.id, Notification.is_read.is_(False))
            .values(is_read=True)
        )
        result = await session.execute(stmt)
        await session.commit()
        return {"updated": result.rowcount or 0, "unread_count": 0}

    id_stmt = (
        select(Notification.id)
        .outerjoin(Course, Notification.course_id == Course.id)
        .where(
            Notification.user_id == user.id,
            Notification.is_read.is_(False),
        )
    )
    id_stmt = apply_notification_semester_filter(id_stmt, mode, target_sem)
    target_ids = list((await session.execute(id_stmt)).scalars().all())
    if not target_ids:
        return {"updated": 0, "unread_count": 0}

    upd = (
        update(Notification)
        .where(Notification.id.in_(target_ids))
        .values(is_read=True)
    )
    result = await session.execute(upd)
    await session.commit()
    return {"updated": result.rowcount or 0, "unread_count": 0}


@router.get("/stream")
async def stream_notifications(
    request: Request,
    user: User = Depends(get_current_user),
) -> StreamingResponse:
    queue = event_bus.subscribe(user.id)

    async def event_generator():
        try:
            yield f"event: connected\ndata: {json.dumps({'user_id': user.id})}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    msg = await asyncio.wait_for(queue.get(), timeout=25.0)
                    event_name = msg.get("event", "message")
                    data_json = json.dumps(msg.get("data", {}))
                    yield f"event: {event_name}\ndata: {data_json}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        except asyncio.CancelledError:
            raise
        finally:
            event_bus.unsubscribe(user.id, queue)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
