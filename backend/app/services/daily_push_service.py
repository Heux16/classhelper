from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.database import ensure_utc, utcnow
from app.models import (
    AcademicHoliday,
    Assignment,
    AttendanceRecord,
    Course,
    ExtraClass,
    Notification,
    TimetableSlot,
    User,
    UserPreference,
)
from app.services.attendance_math import compute_attendance_metrics
from app.services.event_bus import event_bus
from app.services.push_service import send_push_to_user
from app.services.reminder_service import is_course_in_active_semester, serialize_notification

MORNING_WINDOW_MINUTES = 180  # 3h catch-up window after configured morning time
ATTENDANCE_WINDOW_MINUTES = 240  # 4h catch-up window after configured evening time


@dataclass
class DailyPushMessage:
    kind: str  # "morning_brief" | "attendance_nudge"
    title: str
    body: str
    dedupe_key: str
    local_date: str


def _parse_hhmm_minutes(raw: str | None, fallback: str) -> int:
    text = (raw or fallback).strip()
    try:
        hh, mm = map(int, text.split(":"))
        if 0 <= hh <= 23 and 0 <= mm <= 59:
            return hh * 60 + mm
    except Exception:
        pass
    fh, fm = map(int, fallback.split(":"))
    return fh * 60 + fm


def _format_12h(hhmm: str) -> str:
    try:
        h, m = map(int, hhmm.split(":"))
    except ValueError:
        return hhmm
    suffix = "PM" if h >= 12 else "AM"
    h12 = 12 if h % 12 == 0 else h % 12
    return f"{h12}:{m:02d} {suffix}" if m else f"{h12} {suffix}"


def _local_now(now_utc: datetime, offset_minutes: int) -> datetime:
    tz = timezone(timedelta(minutes=offset_minutes))
    return now_utc.astimezone(tz)


async def _load_today_sessions(
    session: AsyncSession,
    user_id: int,
    pref: UserPreference | None,
    iso_date: str,
    weekday: int,
) -> tuple[AcademicHoliday | None, list[dict[str, Any]]]:
    holiday = (
        await session.execute(
            select(AcademicHoliday).where(
                AcademicHoliday.user_id == user_id,
                AcademicHoliday.holiday_date == iso_date,
            )
        )
    ).scalar_one_or_none()

    sessions: list[dict[str, Any]] = []

    if holiday is None and weekday <= 4:
        slot_rows = (
            await session.execute(
                select(TimetableSlot, Course)
                .join(Course, TimetableSlot.course_id == Course.id)
                .where(
                    TimetableSlot.user_id == user_id,
                    TimetableSlot.day_of_week == weekday,
                    Course.is_removed.is_(False),
                )
            )
        ).all()
        for slot, course in slot_rows:
            if not is_course_in_active_semester(course, pref):
                continue
            sessions.append(
                {
                    "session_key": f"slot:{slot.id}:{iso_date}",
                    "course_id": course.id,
                    "course_name": course.name,
                    "start_time": slot.start_time,
                    "end_time": slot.end_time,
                    "class_type": slot.class_type,
                    "room": slot.room or course.room,
                    "kind": "regular",
                }
            )

    extra_rows = (
        await session.execute(
            select(ExtraClass, Course)
            .join(Course, ExtraClass.course_id == Course.id)
            .where(
                ExtraClass.user_id == user_id,
                ExtraClass.class_date == iso_date,
                Course.is_removed.is_(False),
            )
        )
    ).all()
    for extra, course in extra_rows:
        if not is_course_in_active_semester(course, pref):
            continue
        sessions.append(
            {
                "session_key": f"extra:{extra.id}:{iso_date}",
                "course_id": course.id,
                "course_name": course.name,
                "start_time": extra.start_time,
                "end_time": extra.end_time,
                "class_type": extra.class_type,
                "room": extra.room or course.room,
                "kind": "extra",
            }
        )

    sessions.sort(key=lambda s: s["start_time"])
    return holiday, sessions


async def build_morning_brief(
    session: AsyncSession,
    user: User,
    pref: UserPreference | None,
    now_utc: datetime,
) -> tuple[DailyPushMessage | None, str | None]:
    """Compose today's Morning Brief. Returns (message, skip_reason)."""
    offset = pref.timezone_offset_minutes if pref is not None else 330
    local_dt = _local_now(now_utc, offset)
    iso_date = local_dt.strftime("%Y-%m-%d")
    weekday = local_dt.weekday()

    holiday, sessions = await _load_today_sessions(session, user.id, pref, iso_date, weekday)

    assign_rows = (
        await session.execute(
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
    ).all()

    due_today: list[tuple[Assignment, Course]] = []
    for assignment, course in assign_rows:
        if not is_course_in_active_semester(course, pref):
            continue
        due_utc = ensure_utc(assignment.due_at)
        if due_utc is None:
            continue
        due_local = _local_now(due_utc, offset)
        if due_local.strftime("%Y-%m-%d") == iso_date:
            due_today.append((assignment, course))

    due_today.sort(key=lambda pair: ensure_utc(pair[0].due_at) or now_utc)

    if not sessions and not due_today:
        if holiday is not None:
            return None, f"Today is a holiday ({holiday.name}) with no extra classes or deadlines due."
        if weekday >= 5:
            return None, "Weekend with no extra classes or deadlines due today."
        return None, "No classes scheduled and no assignments due today."

    title_parts: list[str] = []
    if sessions:
        title_parts.append(f"{len(sessions)} class{'es' if len(sessions) != 1 else ''}")
    if due_today:
        title_parts.append(
            f"{len(due_today)} deadline{'s' if len(due_today) != 1 else ''} due"
        )
    title = f"Today: {' and '.join(title_parts)}"

    body_segments: list[str] = []
    if holiday is not None:
        body_segments.append(f"Holiday ({holiday.name})")
    if sessions:
        class_preview = []
        for s in sessions[:4]:
            room_part = f" ({s['room']})" if s["room"] else ""
            class_preview.append(f"{_format_12h(s['start_time'])} {s['course_name']}{room_part}")
        if len(sessions) > 4:
            class_preview.append(f"+{len(sessions) - 4} more")
        body_segments.append(", ".join(class_preview))
    if due_today:
        due_titles = [a.title for a, _c in due_today[:2]]
        if len(due_today) > 2:
            due_titles.append(f"+{len(due_today) - 2} more")
        body_segments.append(f"Due today: {', '.join(due_titles)}")

    body = " | ".join(body_segments)[:260]
    return (
        DailyPushMessage(
            kind="morning_brief",
            title=title,
            body=body,
            dedupe_key=f"daily:morning:{iso_date}",
            local_date=iso_date,
        ),
        None,
    )


async def build_attendance_nudge(
    session: AsyncSession,
    user: User,
    pref: UserPreference | None,
    now_utc: datetime,
) -> tuple[DailyPushMessage | None, str | None]:
    """Compose evening Attendance Nudge if any of today's classes are still unmarked."""
    offset = pref.timezone_offset_minutes if pref is not None else 330
    local_dt = _local_now(now_utc, offset)
    iso_date = local_dt.strftime("%Y-%m-%d")
    weekday = local_dt.weekday()

    holiday, sessions = await _load_today_sessions(session, user.id, pref, iso_date, weekday)
    if not sessions:
        if holiday is not None:
            return None, f"Today is a holiday ({holiday.name}) — no attendance to log."
        return None, "No classes scheduled today."

    logged_keys = set(
        (
            await session.execute(
                select(AttendanceRecord.session_key).where(
                    AttendanceRecord.user_id == user.id,
                    AttendanceRecord.class_date == iso_date,
                )
            )
        )
        .scalars()
        .all()
    )

    unmarked = [s for s in sessions if s["session_key"] not in logged_keys]
    if not unmarked:
        return None, "All of today's classes are already marked."

    unmarked_course_ids = list({s["course_id"] for s in unmarked})
    records = list(
        (
            await session.execute(
                select(AttendanceRecord).where(
                    AttendanceRecord.user_id == user.id,
                    AttendanceRecord.course_id.in_(unmarked_course_ids),
                )
            )
        )
        .scalars()
        .all()
    )
    at_risk_names: list[str] = []
    seen_course_names: list[str] = []
    for s in unmarked:
        cname = s["course_name"]
        if cname not in seen_course_names:
            seen_course_names.append(cname)
        cid = s["course_id"]
        crecs = [r for r in records if r.course_id == cid]
        present = sum(1 for r in crecs if r.status == "present")
        absent = sum(1 for r in crecs if r.status == "absent")
        cancelled = sum(1 for r in crecs if r.status == "cancelled")
        metric = compute_attendance_metrics(
            present, absent, cancelled, unit_singular="class", unit_plural="classes"
        )
        if metric["status"] == "danger" and cname not in at_risk_names:
            at_risk_names.append(cname)

    count = len(unmarked)
    title = f"Log attendance for {count} class{'es' if count != 1 else ''} today"
    names_str = ", ".join(seen_course_names[:4])
    if len(seen_course_names) > 4:
        names_str += f" +{len(seen_course_names) - 4} more"
    risk_hint = f" ({', '.join(at_risk_names[:2])} below 75%)" if at_risk_names else ""
    body = (
        f"Unmarked: {names_str}{risk_hint}. Open ClassHelper to mark Present, Absent, or Cancelled."
    )[:260]

    return (
        DailyPushMessage(
            kind="attendance_nudge",
            title=title,
            body=body,
            dedupe_key=f"daily:attendance:{iso_date}",
            local_date=iso_date,
        ),
        None,
    )


async def _dispatch_daily_message(
    session: AsyncSession,
    settings: Settings,
    user: User,
    msg: DailyPushMessage,
    now_utc: datetime,
    *,
    dispatch_push: bool = True,
    persist_notification: bool = True,
) -> tuple[int, int, str | None]:
    if persist_notification:
        notif = Notification(
            user_id=user.id,
            course_id=None,
            kind=msg.kind,
            title=msg.title,
            body=msg.body,
            target_url="/",
            entity_type=None,
            entity_id=None,
            dedupe_key=msg.dedupe_key,
            is_read=False,
            created_at=now_utc,
        )
        session.add(notif)
        await session.commit()
        await session.refresh(notif)
        event_bus.publish(user.id, "notification", serialize_notification(notif))

    delivered = 0
    failed = 0
    errors: list[str] = []
    if dispatch_push:
        delivered, failed = await send_push_to_user(
            session,
            settings,
            user.id,
            {
                "title": msg.title,
                "body": msg.body,
                "url": "/",
                "tag": msg.dedupe_key,
                "kind": msg.kind,
            },
            errors_out=errors,
        )

    return delivered, failed, (errors[0] if errors else None)


async def check_daily_push_for_user(
    session: AsyncSession,
    settings: Settings,
    user: User,
    now: datetime | None = None,
    *,
    dispatch_push: bool = True,
) -> int:
    """Evaluate Morning Brief and Attendance Nudge schedules for a user."""
    pref = (
        await session.execute(
            select(UserPreference).where(UserPreference.user_id == user.id)
        )
    ).scalar_one_or_none()

    current_utc = ensure_utc(now) or utcnow()
    offset = pref.timezone_offset_minutes if pref is not None else 330
    local_dt = _local_now(current_utc, offset)
    now_minutes = local_dt.hour * 60 + local_dt.minute
    iso_date = local_dt.strftime("%Y-%m-%d")

    morning_enabled = pref.morning_brief_enabled if pref is not None else True
    nudge_enabled = pref.attendance_nudge_enabled if pref is not None else True
    if not morning_enabled and not nudge_enabled:
        return 0

    existing_keys = set(
        (
            await session.execute(
                select(Notification.dedupe_key).where(
                    Notification.user_id == user.id,
                    Notification.dedupe_key.in_(
                        (f"daily:morning:{iso_date}", f"daily:attendance:{iso_date}")
                    ),
                )
            )
        )
        .scalars()
        .all()
    )

    sent_count = 0

    if morning_enabled and f"daily:morning:{iso_date}" not in existing_keys:
        target_min = _parse_hhmm_minutes(
            pref.morning_brief_time if pref else None, "08:15"
        )
        if target_min <= now_minutes <= target_min + MORNING_WINDOW_MINUTES:
            msg, _skip = await build_morning_brief(session, user, pref, current_utc)
            if msg is not None:
                await _dispatch_daily_message(
                    session, settings, user, msg, current_utc, dispatch_push=dispatch_push
                )
                sent_count += 1

    if nudge_enabled and f"daily:attendance:{iso_date}" not in existing_keys:
        target_min = _parse_hhmm_minutes(
            pref.attendance_nudge_time if pref else None, "18:30"
        )
        if target_min <= now_minutes <= target_min + ATTENDANCE_WINDOW_MINUTES:
            msg, _skip = await build_attendance_nudge(session, user, pref, current_utc)
            if msg is not None:
                await _dispatch_daily_message(
                    session, settings, user, msg, current_utc, dispatch_push=dispatch_push
                )
                sent_count += 1

    return sent_count


async def send_daily_push_now(
    session: AsyncSession,
    settings: Settings,
    user: User,
    kind: str,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Immediately compose and send a Morning Brief or Attendance Nudge without consuming today's scheduled slot."""
    pref = (
        await session.execute(
            select(UserPreference).where(UserPreference.user_id == user.id)
        )
    ).scalar_one_or_none()
    current_utc = ensure_utc(now) or utcnow()

    if kind == "morning_brief":
        msg, skip_reason = await build_morning_brief(session, user, pref, current_utc)
    else:
        msg, skip_reason = await build_attendance_nudge(session, user, pref, current_utc)

    if msg is None:
        return {
            "sent": False,
            "skipped_reason": skip_reason,
            "title": None,
            "body": None,
            "delivered": 0,
            "failed": 0,
            "detail": None,
        }

    manual_msg = DailyPushMessage(
        kind=msg.kind,
        title=msg.title,
        body=msg.body,
        dedupe_key=f"{msg.dedupe_key}:manual",
        local_date=msg.local_date,
    )
    delivered, failed, detail = await _dispatch_daily_message(
        session,
        settings,
        user,
        manual_msg,
        current_utc,
        dispatch_push=True,
        persist_notification=False,
    )
    return {
        "sent": True,
        "skipped_reason": None,
        "title": msg.title,
        "body": msg.body,
        "delivered": delivered,
        "failed": failed,
        "detail": detail,
    }
