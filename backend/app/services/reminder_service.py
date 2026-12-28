from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.database import ensure_utc, utcnow
from app.models import Assignment, Course, Notification, User, UserPreference
from app.services.event_bus import event_bus
from app.services.push_service import send_push_to_user


def is_course_in_active_semester(course: Course, pref: UserPreference | None) -> bool:
    if pref is None or not pref.current_semester:
        return True
    return course.semester == pref.current_semester


def _format_remaining(delta: timedelta) -> str:
    total_minutes = max(1, int(delta.total_seconds() // 60))
    hours, minutes = divmod(total_minutes, 60)
    if hours >= 24:
        days, rem_hours = divmod(hours, 24)
        return f"{days}d {rem_hours}h" if rem_hours else f"{days}d"
    if hours > 0:
        return f"{hours}h {minutes}m" if minutes else f"{hours}h"
    return f"{minutes}m"


def serialize_notification(notif: Notification) -> dict[str, Any]:
    created_at = ensure_utc(notif.created_at)
    return {
        "id": notif.id,
        "course_id": notif.course_id,
        "kind": notif.kind,
        "title": notif.title,
        "body": notif.body,
        "target_url": notif.target_url,
        "entity_type": notif.entity_type,
        "entity_id": notif.entity_id,
        "is_read": notif.is_read,
        "created_at": created_at.isoformat() if created_at else None,
    }


async def check_reminders_for_user(
    session: AsyncSession,
    settings: Settings,
    user: User,
    now: datetime | None = None,
    *,
    dispatch_push: bool = True,
) -> int:
    """Create and dispatch deduplicated deadline reminders for upcoming assignments."""
    pref_stmt = select(UserPreference).where(UserPreference.user_id == user.id)
    pref = (await session.execute(pref_stmt)).scalar_one_or_none()

    if pref is not None and not pref.notify_reminders:
        return 0

    raw_hours = pref.reminder_hours_json if pref is not None else [24, 2]
    thresholds = sorted({int(h) for h in (raw_hours or []) if int(h) > 0})
    if not thresholds:
        return 0

    current_time = ensure_utc(now) or utcnow()

    stmt = (
        select(Assignment, Course)
        .join(Course, Assignment.course_id == Course.id)
        .where(
            Assignment.user_id == user.id,
            Assignment.due_at.is_not(None),
            Assignment.manual_done.is_(False),
            Assignment.submission_state.notin_(("TURNED_IN", "RETURNED")),
            Course.is_muted.is_(False),
            Course.is_removed.is_(False),
        )
    )
    rows = (await session.execute(stmt)).all()
    if not rows:
        return 0

    existing_keys_stmt = select(Notification.dedupe_key).where(
        Notification.user_id == user.id,
        Notification.dedupe_key.like("reminder:%"),
    )
    existing_keys = {
        key for key in (await session.execute(existing_keys_stmt)).scalars().all() if key
    }

    created_notifications: list[Notification] = []
    for assignment, course in rows:
        if not is_course_in_active_semester(course, pref):
            continue
        due_at = ensure_utc(assignment.due_at)
        if due_at is None or due_at <= current_time:
            continue

        remaining = due_at - current_time
        matching = [h for h in thresholds if remaining <= timedelta(hours=h)]
        if not matching:
            continue

        # Trigger only the tightest matching threshold so an item discovered inside 2h
        # does not fire duplicate 24h and 2h alerts at the same moment.
        target_hours = matching[0]
        due_iso = due_at.isoformat()
        dedupe_key = f"reminder:{assignment.id}:{due_iso}:{target_hours}h"
        if dedupe_key in existing_keys:
            continue

        rem_label = _format_remaining(remaining)
        due_str = due_at.strftime("%b %d at %H:%M UTC")
        notif = Notification(
            user_id=user.id,
            course_id=course.id,
            kind="deadline_reminder",
            title=f"Due in {rem_label}: {assignment.title}",
            body=f"{course.name} deadline is {due_str}",
            target_url=assignment.alternate_link or course.alternate_link,
            entity_type="assignment",
            entity_id=assignment.id,
            dedupe_key=dedupe_key,
            is_read=False,
            created_at=current_time,
        )
        session.add(notif)
        existing_keys.add(dedupe_key)
        created_notifications.append(notif)

    if not created_notifications:
        return 0

    await session.commit()
    for notif in created_notifications:
        await session.refresh(notif)
        payload = serialize_notification(notif)
        event_bus.publish(user.id, "notification", payload)
        if dispatch_push:
            await send_push_to_user(
                session,
                settings,
                user.id,
                {
                    "title": notif.title,
                    "body": notif.body,
                    "url": notif.target_url or "/",
                    "tag": notif.dedupe_key or f"reminder-{notif.id}",
                    "kind": notif.kind,
                },
            )

    return len(created_notifications)
