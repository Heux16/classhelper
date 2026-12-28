from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from itsdangerous import BadSignature, URLSafeSerializer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_settings, get_current_user, get_db_session
from app.api.preferences import resolve_semester_filter
from app.config import Settings
from app.database import ensure_utc, utcnow
from app.models import (
    AcademicHoliday,
    Assignment,
    Course,
    ExtraClass,
    TimetableSlot,
    User,
    UserPreference,
)

router = APIRouter(prefix="/api/v1/calendar", tags=["calendar"])

ICS_FEED_SALT = "classhelper-ics-feed-v1"
ICS_BYDAY = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]


def _ics_serializer(settings: Settings) -> URLSafeSerializer:
    return URLSafeSerializer(settings.session_secret, salt=ICS_FEED_SALT)


def sign_ics_feed_token(settings: Settings, user_id: int) -> str:
    return str(_ics_serializer(settings).dumps({"uid": user_id}))


def verify_ics_feed_token(settings: Settings, token: str) -> int | None:
    try:
        data = _ics_serializer(settings).loads(token)
        if isinstance(data, dict) and isinstance(data.get("uid"), int):
            return int(data["uid"])
    except BadSignature:
        return None
    return None


def _escape_ics_text(raw: str | None) -> str:
    if not raw:
        return ""
    text = raw.replace("\r\n", "\n").replace("\r", "\n")
    text = text.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,")
    return text.replace("\n", "\\n")


def _fold_ics_line(line: str) -> str:
    if len(line) <= 75:
        return line
    chunks: list[str] = []
    remaining = line
    limit = 75
    while len(remaining) > limit:
        chunks.append(remaining[:limit])
        remaining = remaining[limit:]
        limit = 74
    if remaining:
        chunks.append(remaining)
    return "\r\n ".join(chunks)


def _format_utc_ics(dt: datetime) -> str:
    return ensure_utc(dt).strftime("%Y%m%dT%H%M%SZ")  # type: ignore[union-attr]


def _local_hhmm_to_utc(day: date, hhmm: str, offset_minutes: int) -> datetime:
    hh, mm = map(int, hhmm.split(":"))
    tz = timezone(timedelta(minutes=offset_minutes))
    local_dt = datetime(day.year, day.month, day.day, hh, mm, tzinfo=tz)
    return local_dt.astimezone(timezone.utc)


def _work_type_prefix(work_type: str, source: str) -> str:
    upper = (work_type or "").upper()
    if upper in {"EXAM", "QUIZ", "LAB", "VIVA", "PERSONAL"}:
        return f"[{upper.title()}] "
    if source == "gmail":
        return "[Gmail] "
    return ""


async def build_user_ics(
    session: AsyncSession,
    user: User,
    *,
    include_classes: bool = True,
    semester: str | None = None,
) -> str:
    pref = (
        await session.execute(
            select(UserPreference).where(UserPreference.user_id == user.id)
        )
    ).scalar_one_or_none()
    offset_minutes = pref.timezone_offset_minutes if pref is not None else 330

    mode, target_sem = await resolve_semester_filter(session, user.id, semester)
    cal_title = f"ClassHelper — {target_sem}" if mode == "match" and target_sem else "ClassHelper"

    now_utc = utcnow()
    dtstamp = _format_utc_ics(now_utc)

    lines: list[str] = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//ClassHelper//Academic Schedule & Deadlines//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        f"X-WR-CALNAME:{_escape_ics_text(cal_title)}",
        "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
        "X-PUBLISHED-TTL:PT1H",
    ]

    def add_event(event_lines: list[str]) -> None:
        lines.append("BEGIN:VEVENT")
        lines.extend(event_lines)
        lines.append("END:VEVENT")

    assign_stmt = (
        select(Assignment, Course)
        .join(Course, Assignment.course_id == Course.id)
        .where(
            Assignment.user_id == user.id,
            Assignment.due_at.is_not(None),
            Course.is_removed.is_(False),
        )
    )
    if mode == "uncategorized":
        assign_stmt = assign_stmt.where(Course.semester.is_(None))
    elif mode == "match":
        assign_stmt = assign_stmt.where(Course.semester == target_sem)

    for assignment, course in (await session.execute(assign_stmt)).all():
        due_utc = ensure_utc(assignment.due_at)
        if due_utc is None:
            continue
        is_done = assignment.manual_done or (assignment.submission_state or "").upper() in {
            "TURNED_IN",
            "RETURNED",
        }
        prefix = "Done: " if is_done else _work_type_prefix(assignment.work_type, assignment.source)
        summary = f"{prefix}{assignment.title} ({course.name})"
        desc_parts = [f"Course: {course.name}"]
        if assignment.description:
            desc_parts.append(assignment.description.strip())
        if assignment.alternate_link:
            desc_parts.append(f"Link: {assignment.alternate_link}")

        ev: list[str] = [
            f"UID:assignment-{assignment.id}@classhelper.local",
            f"DTSTAMP:{dtstamp}",
            f"SUMMARY:{_escape_ics_text(summary)}",
            f"DESCRIPTION:{_escape_ics_text(chr(10).join(desc_parts))}",
        ]
        if assignment.has_due_time:
            ev.append(f"DTSTART:{_format_utc_ics(due_utc)}")
            ev.append(f"DTEND:{_format_utc_ics(due_utc + timedelta(minutes=30))}")
        else:
            local_day = due_utc.astimezone(timezone(timedelta(minutes=offset_minutes))).date()
            ev.append(f"DTSTART;VALUE=DATE:{local_day.strftime('%Y%m%d')}")
            ev.append(f"DTEND;VALUE=DATE:{(local_day + timedelta(days=1)).strftime('%Y%m%d')}")

        if assignment.alternate_link:
            ev.append(f"URL:{assignment.alternate_link}")
        if not is_done:
            ev.extend(
                [
                    "BEGIN:VALARM",
                    "TRIGGER:-PT2H",
                    "ACTION:DISPLAY",
                    f"DESCRIPTION:{_escape_ics_text(summary)} is due in 2 hours",
                    "END:VALARM",
                ]
            )
        add_event(ev)

    holidays = list(
        (
            await session.execute(
                select(AcademicHoliday)
                .where(AcademicHoliday.user_id == user.id)
                .order_by(AcademicHoliday.holiday_date.asc())
            )
        )
        .scalars()
        .all()
    )
    holiday_dates: set[date] = set()
    for hol in holidays:
        hdate = datetime.strptime(hol.holiday_date, "%Y-%m-%d").date()
        holiday_dates.add(hdate)
        add_event(
            [
                f"UID:holiday-{hol.id}@classhelper.local",
                f"DTSTAMP:{dtstamp}",
                f"DTSTART;VALUE=DATE:{hdate.strftime('%Y%m%d')}",
                f"DTEND;VALUE=DATE:{(hdate + timedelta(days=1)).strftime('%Y%m%d')}",
                f"SUMMARY:{_escape_ics_text(f'Holiday: {hol.name}')}",
                "TRANSP:TRANSPARENT",
            ]
        )

    if include_classes:
        local_today = now_utc.astimezone(timezone(timedelta(minutes=offset_minutes))).date()
        week_monday = local_today - timedelta(days=local_today.weekday())

        slot_stmt = (
            select(TimetableSlot, Course)
            .join(Course, TimetableSlot.course_id == Course.id)
            .where(TimetableSlot.user_id == user.id, Course.is_removed.is_(False))
        )
        if mode == "uncategorized":
            slot_stmt = slot_stmt.where(Course.semester.is_(None))
        elif mode == "match":
            slot_stmt = slot_stmt.where(Course.semester == target_sem)

        for slot, course in (await session.execute(slot_stmt)).all():
            first_day = week_monday + timedelta(days=slot.day_of_week)
            dtstart = _local_hhmm_to_utc(first_day, slot.start_time, offset_minutes)
            dtend = _local_hhmm_to_utc(first_day, slot.end_time, offset_minutes)
            room = slot.room or course.room
            ev = [
                f"UID:timetable-{slot.id}@classhelper.local",
                f"DTSTAMP:{dtstamp}",
                f"DTSTART:{_format_utc_ics(dtstart)}",
                f"DTEND:{_format_utc_ics(dtend)}",
                f"RRULE:FREQ=WEEKLY;BYDAY={ICS_BYDAY[slot.day_of_week]};COUNT=20",
                f"SUMMARY:{_escape_ics_text(f'{course.name} ({slot.class_type.title()})')}",
            ]
            if room:
                ev.append(f"LOCATION:{_escape_ics_text(room)}")

            exdates = [
                _format_utc_ics(_local_hhmm_to_utc(hday, slot.start_time, offset_minutes))
                for hday in sorted(holiday_dates)
                if hday >= first_day and hday.weekday() == slot.day_of_week
            ]
            if exdates:
                ev.append(f"EXDATE:{','.join(exdates)}")
            add_event(ev)

        extra_stmt = (
            select(ExtraClass, Course)
            .join(Course, ExtraClass.course_id == Course.id)
            .where(ExtraClass.user_id == user.id, Course.is_removed.is_(False))
        )
        if mode == "uncategorized":
            extra_stmt = extra_stmt.where(Course.semester.is_(None))
        elif mode == "match":
            extra_stmt = extra_stmt.where(Course.semester == target_sem)

        for extra, course in (await session.execute(extra_stmt)).all():
            cday = datetime.strptime(extra.class_date, "%Y-%m-%d").date()
            dtstart = _local_hhmm_to_utc(cday, extra.start_time, offset_minutes)
            dtend = _local_hhmm_to_utc(cday, extra.end_time, offset_minutes)
            room = extra.room or course.room
            ev = [
                f"UID:extra-{extra.id}@classhelper.local",
                f"DTSTAMP:{dtstamp}",
                f"DTSTART:{_format_utc_ics(dtstart)}",
                f"DTEND:{_format_utc_ics(dtend)}",
                f"SUMMARY:{_escape_ics_text(f'Extra class: {course.name} ({extra.class_type.title()})')}",
            ]
            if room:
                ev.append(f"LOCATION:{_escape_ics_text(room)}")
            if extra.note:
                ev.append(f"DESCRIPTION:{_escape_ics_text(extra.note)}")
            add_event(ev)

    lines.append("END:VCALENDAR")
    return "\r\n".join(_fold_ics_line(line) for line in lines) + "\r\n"


@router.get("/feed-url")
async def get_calendar_feed_url(
    user: User = Depends(get_current_user),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    token = sign_ics_feed_token(settings, user.id)
    base = settings.api_base_url.rstrip("/")
    return {
        "feed_url": f"{base}/api/v1/calendar/feed/{token}.ics",
        "deadlines_only_url": f"{base}/api/v1/calendar/feed/{token}.ics?include_classes=false",
        "download_url": f"{base}/api/v1/calendar/export.ics",
    }


@router.get("/export.ics")
async def download_calendar_ics(
    include_classes: bool = Query(default=True),
    semester: str | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> Response:
    ics_text = await build_user_ics(
        session, user, include_classes=include_classes, semester=semester
    )
    return Response(
        content=ics_text,
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="classhelper.ics"'},
    )


@router.get("/feed/{token}.ics")
async def subscribe_calendar_ics(
    token: str,
    include_classes: bool = Query(default=True),
    semester: str | None = None,
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> Response:
    user_id = verify_ics_feed_token(settings, token)
    if user_id is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Invalid calendar feed token"
        )
    user = await session.get(User, user_id)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Calendar owner not found"
        )
    ics_text = await build_user_ics(
        session, user, include_classes=include_classes, semester=semester
    )
    return Response(
        content=ics_text,
        media_type="text/calendar; charset=utf-8",
        headers={"Cache-Control": "private, max-age=300"},
    )
