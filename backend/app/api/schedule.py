from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_settings, get_current_user, get_db_session
from app.api.preferences import resolve_semester_filter
from app.config import Settings
from app.database import async_session_factory, ensure_utc, utcnow
from app.models import (
    AcademicHoliday,
    Assignment,
    AttendanceRecord,
    Course,
    ExtraClass,
    TimetableSlot,
    User,
    UserPreference,
)
from app.services.attendance_math import compute_attendance_metrics
from app.services.gmail_sync_service import sync_user_gmail
from app.services.holiday_extractor import extract_holidays_from_image
from app.services.sync_service import sync_user_classroom

logger = logging.getLogger(__name__)
_WIDGET_SYNC_COOLDOWN: dict[int, datetime] = {}

router = APIRouter(prefix="/api/v1/schedule", tags=["schedule"])

DAY_NAMES = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
]

LUNCH_START_MIN = 13 * 60  # 13:00
LUNCH_END_MIN = 14 * 60  # 14:00
TIMETABLE_START_MIN = 9 * 60  # 09:00
TIMETABLE_END_MIN = 18 * 60  # 18:00


class TimetableSlotCreate(BaseModel):
    course_id: int
    day_of_week: int = Field(ge=0, le=4)
    start_time: str = Field(pattern=r"^\d{2}:\d{2}$")
    duration_hours: Literal[1, 2] = 1
    class_type: Literal["lecture", "lab", "tutorial"] = "lecture"
    room: str | None = Field(default=None, max_length=128)


class TimetableSlotUpdate(BaseModel):
    course_id: int | None = None
    day_of_week: int | None = Field(default=None, ge=0, le=4)
    start_time: str | None = Field(default=None, pattern=r"^\d{2}:\d{2}$")
    duration_hours: Literal[1, 2] | None = None
    class_type: Literal["lecture", "lab", "tutorial"] | None = None
    room: str | None = Field(default=None, max_length=128)


class ExtraClassCreate(BaseModel):
    course_id: int
    class_date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    start_time: str = Field(pattern=r"^\d{2}:\d{2}$")
    duration_hours: Literal[1, 2] = 1
    class_type: Literal["lecture", "lab", "tutorial"] = "lecture"
    room: str | None = Field(default=None, max_length=128)
    note: str | None = Field(default=None, max_length=255)


class AttendanceUpsert(BaseModel):
    class_date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    timetable_slot_id: int | None = None
    extra_class_id: int | None = None
    status: Literal["present", "absent", "cancelled"] | None = None
    note: str | None = Field(default=None, max_length=255)


class HolidayCreate(BaseModel):
    start_date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    end_date: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    name: str = Field(min_length=1, max_length=255)
    source: Literal["manual", "image"] = "manual"


class HolidayItemInput(BaseModel):
    date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    name: str = Field(min_length=1, max_length=255)
    source: Literal["manual", "image"] = "image"


class HolidayBulkCreate(BaseModel):
    items: list[HolidayItemInput]


class HolidayImageExtractRequest(BaseModel):
    image_base64: str = Field(min_length=16)
    mime_type: str = Field(default="image/png", max_length=64)
    default_year: int | None = Field(default=None, ge=2020, le=2100)
    auto_save: bool = False


def _parse_hhmm(raw: str) -> int:
    try:
        hh, mm = raw.split(":")
        h, m = int(hh), int(mm)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Time must be in HH:MM 24-hour format",
        ) from exc
    if not (0 <= h <= 23 and 0 <= m <= 59):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Invalid clock time",
        )
    return h * 60 + m


def _format_hhmm(total_minutes: int) -> str:
    return f"{total_minutes // 60:02d}:{total_minutes % 60:02d}"


def _parse_iso_date(raw: str) -> date:
    try:
        return datetime.strptime(raw, "%Y-%m-%d").date()
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Invalid date: {raw}. Use YYYY-MM-DD.",
        ) from exc


def _validate_timetable_window(start_time: str, duration_hours: int) -> tuple[str, str]:
    start_min = _parse_hhmm(start_time)
    end_min = start_min + duration_hours * 60
    if start_min < TIMETABLE_START_MIN:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Timetable classes must start at or after 09:00 (9:00 AM).",
        )
    if end_min > TIMETABLE_END_MIN:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Timetable classes must finish by 18:00 (6:00 PM).",
        )
    if start_min < LUNCH_END_MIN and end_min > LUNCH_START_MIN:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Time slot overlaps the 1:00 PM – 2:00 PM lunch break.",
        )
    return _format_hhmm(start_min), _format_hhmm(end_min)


def _validate_extra_window(start_time: str, duration_hours: int) -> tuple[str, str]:
    start_min = _parse_hhmm(start_time)
    end_min = start_min + duration_hours * 60
    if start_min < 7 * 60 or end_min > 21 * 60:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Extra classes must fall between 07:00 and 21:00.",
        )
    return _format_hhmm(start_min), _format_hhmm(end_min)


def _apply_course_semester_filter(stmt, mode: str, target_semester: str | None):
    if mode == "uncategorized":
        return stmt.where(Course.semester.is_(None))
    if mode == "match":
        return stmt.where(Course.semester == target_semester)
    return stmt


def _serialize_slot(slot: TimetableSlot, course: Course) -> dict[str, Any]:
    return {
        "id": slot.id,
        "course_id": course.id,
        "course_name": course.name,
        "course_color_index": course.color_index,
        "course_semester": course.semester,
        "day_of_week": slot.day_of_week,
        "day_name": DAY_NAMES[slot.day_of_week],
        "start_time": slot.start_time,
        "end_time": slot.end_time,
        "duration_hours": slot.duration_hours,
        "class_type": slot.class_type,
        "room": slot.room or course.room,
    }


def _serialize_holiday(row: AcademicHoliday) -> dict[str, Any]:
    return {
        "id": row.id,
        "date": row.holiday_date,
        "name": row.name,
        "source": row.source,
    }


async def _check_slot_overlap(
    session: AsyncSession,
    user_id: int,
    target_course: Course,
    day_of_week: int,
    start_time: str,
    end_time: str,
    *,
    exclude_slot_id: int | None = None,
) -> None:
    new_start = _parse_hhmm(start_time)
    new_end = _parse_hhmm(end_time)

    stmt = (
        select(TimetableSlot, Course)
        .join(Course, TimetableSlot.course_id == Course.id)
        .where(
            TimetableSlot.user_id == user_id,
            TimetableSlot.day_of_week == day_of_week,
            Course.is_removed.is_(False),
        )
    )
    if target_course.semester is not None:
        stmt = stmt.where(Course.semester == target_course.semester)
    if exclude_slot_id is not None:
        stmt = stmt.where(TimetableSlot.id != exclude_slot_id)

    rows = (await session.execute(stmt)).all()
    for existing_slot, existing_course in rows:
        ex_start = _parse_hhmm(existing_slot.start_time)
        ex_end = _parse_hhmm(existing_slot.end_time)
        if ex_start < new_end and new_start < ex_end:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"Overlaps with {existing_course.name} "
                    f"({existing_slot.start_time}–{existing_slot.end_time}) on {DAY_NAMES[day_of_week]}."
                ),
            )


async def _compute_course_summary(
    session: AsyncSession, user_id: int, course: Course
) -> dict[str, Any]:
    records = list(
        (
            await session.execute(
                select(AttendanceRecord).where(
                    AttendanceRecord.user_id == user_id,
                    AttendanceRecord.course_id == course.id,
                )
            )
        )
        .scalars()
        .all()
    )
    hrs_present = sum(r.duration_hours for r in records if r.status == "present")
    hrs_absent = sum(r.duration_hours for r in records if r.status == "absent")
    hrs_cancelled = sum(r.duration_hours for r in records if r.status == "cancelled")

    ses_present = sum(1 for r in records if r.status == "present")
    ses_absent = sum(1 for r in records if r.status == "absent")
    ses_cancelled = sum(1 for r in records if r.status == "cancelled")

    return {
        "course_id": course.id,
        "course_name": course.name,
        "course_color_index": course.color_index,
        "course_semester": course.semester,
        "by_hours": compute_attendance_metrics(
            hrs_present,
            hrs_absent,
            hrs_cancelled,
            unit_singular="hour",
            unit_plural="hours",
        ),
        "by_sessions": compute_attendance_metrics(
            ses_present,
            ses_absent,
            ses_cancelled,
            unit_singular="class",
            unit_plural="classes",
        ),
    }


@router.get("/timetable")
async def list_timetable(
    semester: str | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    mode, target_sem = await resolve_semester_filter(session, user.id, semester)
    stmt = (
        select(TimetableSlot, Course)
        .join(Course, TimetableSlot.course_id == Course.id)
        .where(TimetableSlot.user_id == user.id, Course.is_removed.is_(False))
    )
    stmt = _apply_course_semester_filter(stmt, mode, target_sem)
    rows = (await session.execute(stmt)).all()

    items = [_serialize_slot(slot, course) for slot, course in rows]
    items.sort(key=lambda s: (s["day_of_week"], s["start_time"], s["id"]))
    return {
        "items": items,
        "lunch_break": {
            "start_time": "13:00",
            "end_time": "14:00",
            "label": "Lunch break",
        },
    }


@router.post("/timetable")
async def create_timetable_slot(
    payload: TimetableSlotCreate,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    course = (
        await session.execute(
            select(Course).where(
                Course.id == payload.course_id,
                Course.user_id == user.id,
                Course.is_removed.is_(False),
            )
        )
    ).scalar_one_or_none()
    if course is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Course not found")

    start_hhmm, end_hhmm = _validate_timetable_window(payload.start_time, payload.duration_hours)
    await _check_slot_overlap(
        session,
        user.id,
        course,
        payload.day_of_week,
        start_hhmm,
        end_hhmm,
    )

    cleaned_room = " ".join((payload.room or "").split()).strip() or None
    slot = TimetableSlot(
        user_id=user.id,
        course_id=course.id,
        day_of_week=payload.day_of_week,
        start_time=start_hhmm,
        end_time=end_hhmm,
        duration_hours=payload.duration_hours,
        class_type=payload.class_type,
        room=cleaned_room,
    )
    session.add(slot)
    await session.commit()
    await session.refresh(slot)
    return _serialize_slot(slot, course)


@router.patch("/timetable/{slot_id}")
async def update_timetable_slot(
    slot_id: int,
    payload: TimetableSlotUpdate,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    slot = (
        await session.execute(
            select(TimetableSlot).where(
                TimetableSlot.id == slot_id,
                TimetableSlot.user_id == user.id,
            )
        )
    ).scalar_one_or_none()
    if slot is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Timetable slot not found"
        )

    next_course_id = payload.course_id if payload.course_id is not None else slot.course_id
    course = (
        await session.execute(
            select(Course).where(
                Course.id == next_course_id,
                Course.user_id == user.id,
                Course.is_removed.is_(False),
            )
        )
    ).scalar_one_or_none()
    if course is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Course not found")

    next_day = payload.day_of_week if payload.day_of_week is not None else slot.day_of_week
    next_start = payload.start_time if payload.start_time is not None else slot.start_time
    next_dur = payload.duration_hours if payload.duration_hours is not None else slot.duration_hours
    start_hhmm, end_hhmm = _validate_timetable_window(next_start, next_dur)

    await _check_slot_overlap(
        session,
        user.id,
        course,
        next_day,
        start_hhmm,
        end_hhmm,
        exclude_slot_id=slot.id,
    )

    slot.course_id = course.id
    slot.day_of_week = next_day
    slot.start_time = start_hhmm
    slot.end_time = end_hhmm
    slot.duration_hours = next_dur
    if payload.class_type is not None:
        slot.class_type = payload.class_type
    if "room" in payload.model_fields_set:
        slot.room = " ".join((payload.room or "").split()).strip() or None

    await session.commit()
    await session.refresh(slot)
    return _serialize_slot(slot, course)


@router.delete("/timetable/{slot_id}")
async def delete_timetable_slot(
    slot_id: int,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    slot = (
        await session.execute(
            select(TimetableSlot).where(
                TimetableSlot.id == slot_id,
                TimetableSlot.user_id == user.id,
            )
        )
    ).scalar_one_or_none()
    if slot is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Timetable slot not found"
        )
    await session.delete(slot)
    await session.commit()
    return {"deleted": True, "id": slot_id}


@router.get("/day")
async def get_day_schedule(
    date_str: str | None = Query(default=None, alias="date"),
    semester: str | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    target_date = _parse_iso_date(date_str) if date_str else date.today()
    iso_date = target_date.strftime("%Y-%m-%d")
    dow = target_date.weekday()

    mode, target_sem = await resolve_semester_filter(session, user.id, semester)

    holiday_row = (
        await session.execute(
            select(AcademicHoliday).where(
                AcademicHoliday.user_id == user.id,
                AcademicHoliday.holiday_date == iso_date,
            )
        )
    ).scalar_one_or_none()

    slot_stmt = (
        select(TimetableSlot, Course)
        .join(Course, TimetableSlot.course_id == Course.id)
        .where(
            TimetableSlot.user_id == user.id,
            TimetableSlot.day_of_week == dow,
            Course.is_removed.is_(False),
        )
    )
    slot_stmt = _apply_course_semester_filter(slot_stmt, mode, target_sem)
    slot_rows = (await session.execute(slot_stmt)).all()

    extra_stmt = (
        select(ExtraClass, Course)
        .join(Course, ExtraClass.course_id == Course.id)
        .where(
            ExtraClass.user_id == user.id,
            ExtraClass.class_date == iso_date,
            Course.is_removed.is_(False),
        )
    )
    extra_stmt = _apply_course_semester_filter(extra_stmt, mode, target_sem)
    extra_rows = (await session.execute(extra_stmt)).all()

    att_rows = list(
        (
            await session.execute(
                select(AttendanceRecord).where(
                    AttendanceRecord.user_id == user.id,
                    AttendanceRecord.class_date == iso_date,
                )
            )
        )
        .scalars()
        .all()
    )
    att_by_key = {row.session_key: row for row in att_rows}

    sessions: list[dict[str, Any]] = []
    for slot, course in slot_rows:
        skey = f"slot:{slot.id}:{iso_date}"
        rec = att_by_key.get(skey)
        sessions.append(
            {
                "session_key": skey,
                "kind": "regular",
                "timetable_slot_id": slot.id,
                "extra_class_id": None,
                "course_id": course.id,
                "course_name": course.name,
                "course_color_index": course.color_index,
                "course_semester": course.semester,
                "start_time": slot.start_time,
                "end_time": slot.end_time,
                "duration_hours": slot.duration_hours,
                "class_type": slot.class_type,
                "room": slot.room or course.room,
                "note": rec.note if rec else None,
                "is_holiday_skipped": holiday_row is not None,
                "attendance_status": rec.status if rec else None,
            }
        )

    for extra, course in extra_rows:
        skey = f"extra:{extra.id}:{iso_date}"
        rec = att_by_key.get(skey)
        sessions.append(
            {
                "session_key": skey,
                "kind": "extra",
                "timetable_slot_id": None,
                "extra_class_id": extra.id,
                "course_id": course.id,
                "course_name": course.name,
                "course_color_index": course.color_index,
                "course_semester": course.semester,
                "start_time": extra.start_time,
                "end_time": extra.end_time,
                "duration_hours": extra.duration_hours,
                "class_type": extra.class_type,
                "room": extra.room or course.room,
                "note": (rec.note if rec and rec.note else extra.note),
                "is_holiday_skipped": False,
                "attendance_status": rec.status if rec else None,
            }
        )

    sessions.sort(key=lambda item: (item["start_time"], 0 if item["kind"] == "regular" else 1))

    return {
        "date": iso_date,
        "day_of_week": dow,
        "day_name": DAY_NAMES[dow],
        "holiday": _serialize_holiday(holiday_row) if holiday_row else None,
        "lunch_break": {
            "start_time": "13:00",
            "end_time": "14:00",
            "label": "Lunch break",
        },
        "sessions": sessions,
    }


@router.get("/range")
async def get_schedule_range(
    start: str = Query(pattern=r"^\d{4}-\d{2}-\d{2}$"),
    end: str = Query(pattern=r"^\d{4}-\d{2}-\d{2}$"),
    semester: str | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    start_d = _parse_iso_date(start)
    end_d = _parse_iso_date(end)
    if end_d < start_d or (end_d - start_d).days > 62:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Date range must be valid and at most 62 days.",
        )

    mode, target_sem = await resolve_semester_filter(session, user.id, semester)

    extra_stmt = (
        select(ExtraClass, Course)
        .join(Course, ExtraClass.course_id == Course.id)
        .where(
            ExtraClass.user_id == user.id,
            ExtraClass.class_date >= start,
            ExtraClass.class_date <= end,
            Course.is_removed.is_(False),
        )
    )
    extra_stmt = _apply_course_semester_filter(extra_stmt, mode, target_sem)
    extra_rows = (await session.execute(extra_stmt)).all()

    att_rows = list(
        (
            await session.execute(
                select(AttendanceRecord).where(
                    AttendanceRecord.user_id == user.id,
                    AttendanceRecord.class_date >= start,
                    AttendanceRecord.class_date <= end,
                )
            )
        )
        .scalars()
        .all()
    )
    attendance_map = {row.session_key: row.status for row in att_rows}

    extras = [
        {
            "id": extra.id,
            "session_key": f"extra:{extra.id}:{extra.class_date}",
            "kind": "extra",
            "timetable_slot_id": None,
            "extra_class_id": extra.id,
            "course_id": course.id,
            "course_name": course.name,
            "course_color_index": course.color_index,
            "course_semester": course.semester,
            "class_date": extra.class_date,
            "start_time": extra.start_time,
            "end_time": extra.end_time,
            "duration_hours": extra.duration_hours,
            "class_type": extra.class_type,
            "room": extra.room or course.room,
            "note": extra.note,
            "attendance_status": attendance_map.get(f"extra:{extra.id}:{extra.class_date}"),
        }
        for extra, course in extra_rows
    ]
    extras.sort(key=lambda e: (e["class_date"], e["start_time"]))

    return {
        "start": start,
        "end": end,
        "extra_classes": extras,
        "attendance": attendance_map,
    }


@router.post("/extra-classes")
async def create_extra_class(
    payload: ExtraClassCreate,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    _parse_iso_date(payload.class_date)
    course = (
        await session.execute(
            select(Course).where(
                Course.id == payload.course_id,
                Course.user_id == user.id,
                Course.is_removed.is_(False),
            )
        )
    ).scalar_one_or_none()
    if course is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Course not found")

    start_hhmm, end_hhmm = _validate_extra_window(payload.start_time, payload.duration_hours)
    cleaned_room = " ".join((payload.room or "").split()).strip() or None
    cleaned_note = " ".join((payload.note or "").split()).strip() or None

    extra = ExtraClass(
        user_id=user.id,
        course_id=course.id,
        class_date=payload.class_date,
        start_time=start_hhmm,
        end_time=end_hhmm,
        duration_hours=payload.duration_hours,
        class_type=payload.class_type,
        room=cleaned_room,
        note=cleaned_note,
    )
    session.add(extra)
    await session.commit()
    await session.refresh(extra)
    return {
        "id": extra.id,
        "session_key": f"extra:{extra.id}:{extra.class_date}",
        "kind": "extra",
        "timetable_slot_id": None,
        "extra_class_id": extra.id,
        "course_id": course.id,
        "course_name": course.name,
        "course_color_index": course.color_index,
        "course_semester": course.semester,
        "class_date": extra.class_date,
        "start_time": extra.start_time,
        "end_time": extra.end_time,
        "duration_hours": extra.duration_hours,
        "class_type": extra.class_type,
        "room": extra.room or course.room,
        "note": extra.note,
        "is_holiday_skipped": False,
        "attendance_status": None,
    }


@router.delete("/extra-classes/{extra_id}")
async def delete_extra_class(
    extra_id: int,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    extra = (
        await session.execute(
            select(ExtraClass).where(
                ExtraClass.id == extra_id,
                ExtraClass.user_id == user.id,
            )
        )
    ).scalar_one_or_none()
    if extra is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Extra class not found")
    await session.delete(extra)
    await session.commit()
    return {"deleted": True, "id": extra_id}


@router.put("/attendance")
async def upsert_attendance(
    payload: AttendanceUpsert,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    _parse_iso_date(payload.class_date)
    if (payload.timetable_slot_id is None) == (payload.extra_class_id is None):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Provide exactly one of timetable_slot_id or extra_class_id.",
        )

    course: Course | None = None
    duration_hours = 1
    session_key = ""

    if payload.timetable_slot_id is not None:
        row = (
            await session.execute(
                select(TimetableSlot, Course)
                .join(Course, TimetableSlot.course_id == Course.id)
                .where(
                    TimetableSlot.id == payload.timetable_slot_id,
                    TimetableSlot.user_id == user.id,
                    Course.is_removed.is_(False),
                )
            )
        ).first()
        if row is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Timetable slot not found"
            )
        slot, course = row
        duration_hours = slot.duration_hours
        session_key = f"slot:{slot.id}:{payload.class_date}"
    else:
        row = (
            await session.execute(
                select(ExtraClass, Course)
                .join(Course, ExtraClass.course_id == Course.id)
                .where(
                    ExtraClass.id == payload.extra_class_id,
                    ExtraClass.user_id == user.id,
                    Course.is_removed.is_(False),
                )
            )
        ).first()
        if row is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Extra class not found"
            )
        extra, course = row
        duration_hours = extra.duration_hours
        session_key = f"extra:{extra.id}:{payload.class_date}"

    existing = (
        await session.execute(
            select(AttendanceRecord).where(
                AttendanceRecord.user_id == user.id,
                AttendanceRecord.session_key == session_key,
            )
        )
    ).scalar_one_or_none()

    if payload.status is None:
        if existing is not None:
            await session.delete(existing)
    else:
        cleaned_note = " ".join((payload.note or "").split()).strip() or None
        if existing is None:
            session.add(
                AttendanceRecord(
                    user_id=user.id,
                    course_id=course.id,
                    class_date=payload.class_date,
                    timetable_slot_id=payload.timetable_slot_id,
                    extra_class_id=payload.extra_class_id,
                    session_key=session_key,
                    status=payload.status,
                    duration_hours=duration_hours,
                    note=cleaned_note,
                )
            )
        else:
            existing.status = payload.status
            existing.duration_hours = duration_hours
            if "note" in payload.model_fields_set:
                existing.note = cleaned_note

    await session.commit()
    summary = await _compute_course_summary(session, user.id, course)
    return {
        "ok": True,
        "session_key": session_key,
        "status": payload.status,
        "course_summary": summary,
    }


@router.get("/attendance/summary")
async def get_attendance_summary(
    semester: str | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    mode, target_sem = await resolve_semester_filter(session, user.id, semester)
    course_stmt = select(Course).where(
        Course.user_id == user.id,
        Course.is_removed.is_(False),
        Course.source != "manual",
    )
    course_stmt = _apply_course_semester_filter(course_stmt, mode, target_sem)
    courses = list((await session.execute(course_stmt)).scalars().all())
    courses.sort(key=lambda c: c.name.lower())

    course_ids = [c.id for c in courses]
    records: list[AttendanceRecord] = []
    if course_ids:
        records = list(
            (
                await session.execute(
                    select(AttendanceRecord).where(
                        AttendanceRecord.user_id == user.id,
                        AttendanceRecord.course_id.in_(course_ids),
                    )
                )
            )
            .scalars()
            .all()
        )

    by_course: dict[int, list[AttendanceRecord]] = {c.id: [] for c in courses}
    for rec in records:
        if rec.course_id in by_course:
            by_course[rec.course_id].append(rec)

    items: list[dict[str, Any]] = []
    total_hp = total_ha = total_hc = 0
    total_sp = total_sa = total_sc = 0

    for course in courses:
        crecs = by_course[course.id]
        hp = sum(r.duration_hours for r in crecs if r.status == "present")
        ha = sum(r.duration_hours for r in crecs if r.status == "absent")
        hc = sum(r.duration_hours for r in crecs if r.status == "cancelled")

        sp = sum(1 for r in crecs if r.status == "present")
        sa = sum(1 for r in crecs if r.status == "absent")
        sc = sum(1 for r in crecs if r.status == "cancelled")

        total_hp += hp
        total_ha += ha
        total_hc += hc
        total_sp += sp
        total_sa += sa
        total_sc += sc

        items.append(
            {
                "course_id": course.id,
                "course_name": course.name,
                "course_color_index": course.color_index,
                "course_semester": course.semester,
                "by_hours": compute_attendance_metrics(
                    hp, ha, hc, unit_singular="hour", unit_plural="hours"
                ),
                "by_sessions": compute_attendance_metrics(
                    sp, sa, sc, unit_singular="class", unit_plural="classes"
                ),
            }
        )

    return {
        "items": items,
        "overall_by_hours": compute_attendance_metrics(
            total_hp, total_ha, total_hc, unit_singular="hour", unit_plural="hours"
        ),
        "overall_by_sessions": compute_attendance_metrics(
            total_sp, total_sa, total_sc, unit_singular="class", unit_plural="classes"
        ),
    }


@router.get("/holidays")
async def list_holidays(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, list[dict[str, Any]]]:
    rows = list(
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
    return {"items": [_serialize_holiday(r) for r in rows]}


@router.post("/holidays")
async def create_holiday(
    payload: HolidayCreate,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    start_d = _parse_iso_date(payload.start_date)
    end_d = _parse_iso_date(payload.end_date) if payload.end_date else start_d
    if end_d < start_d:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="End date cannot be earlier than start date.",
        )
    span_days = (end_d - start_d).days
    if span_days > 60:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Holiday range cannot exceed 60 days.",
        )

    clean_name = " ".join(payload.name.split()).strip()
    if not clean_name:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Holiday name is required.",
        )

    created_or_updated: list[AcademicHoliday] = []
    for offset in range(span_days + 1):
        iso = (start_d + timedelta(days=offset)).strftime("%Y-%m-%d")
        existing = (
            await session.execute(
                select(AcademicHoliday).where(
                    AcademicHoliday.user_id == user.id,
                    AcademicHoliday.holiday_date == iso,
                )
            )
        ).scalar_one_or_none()
        if existing is None:
            row = AcademicHoliday(
                user_id=user.id,
                holiday_date=iso,
                name=clean_name,
                source=payload.source,
            )
            session.add(row)
            created_or_updated.append(row)
        else:
            existing.name = clean_name
            existing.source = payload.source
            created_or_updated.append(existing)

    await session.commit()
    for row in created_or_updated:
        await session.refresh(row)
    return {"items": [_serialize_holiday(r) for r in created_or_updated]}


@router.post("/holidays/bulk")
async def bulk_save_holidays(
    payload: HolidayBulkCreate,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    saved = 0
    for item in payload.items:
        _parse_iso_date(item.date)
        clean_name = " ".join(item.name.split()).strip()
        if not clean_name:
            continue
        existing = (
            await session.execute(
                select(AcademicHoliday).where(
                    AcademicHoliday.user_id == user.id,
                    AcademicHoliday.holiday_date == item.date,
                )
            )
        ).scalar_one_or_none()
        if existing is None:
            session.add(
                AcademicHoliday(
                    user_id=user.id,
                    holiday_date=item.date,
                    name=clean_name,
                    source=item.source,
                )
            )
        else:
            existing.name = clean_name
            existing.source = item.source
        saved += 1

    await session.commit()
    rows = list(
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
    return {"saved": saved, "items": [_serialize_holiday(r) for r in rows]}


@router.delete("/holidays/{holiday_id}")
async def delete_holiday(
    holiday_id: int,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    row = (
        await session.execute(
            select(AcademicHoliday).where(
                AcademicHoliday.id == holiday_id,
                AcademicHoliday.user_id == user.id,
            )
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Holiday not found")
    await session.delete(row)
    await session.commit()
    return {"deleted": True, "id": holiday_id}


@router.post("/holidays/extract-image")
async def extract_holidays_image(
    payload: HolidayImageExtractRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    user_id = user.id
    # Release any open SQLite read snapshot before slow Gemini Vision HTTP call
    await session.rollback()
    try:
        extracted = await extract_holidays_from_image(
            payload.image_base64,
            payload.mime_type,
            settings,
            default_year=payload.default_year,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)
        ) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc

    saved_count = 0
    if payload.auto_save and extracted:
        for item in extracted:
            existing = (
                await session.execute(
                    select(AcademicHoliday).where(
                        AcademicHoliday.user_id == user_id,
                        AcademicHoliday.holiday_date == item["date"],
                    )
                )
            ).scalar_one_or_none()
            if existing is None:
                session.add(
                    AcademicHoliday(
                        user_id=user_id,
                        holiday_date=item["date"],
                        name=item["name"],
                        source="image",
                    )
                )
            else:
                existing.name = item["name"]
                existing.source = "image"
            saved_count += 1
        await session.commit()

    return {"extracted": extracted, "saved_count": saved_count}


DAY_SHORT_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


def _derive_widget_assignment_status(assignment: Assignment, now: datetime) -> str:
    state = (assignment.submission_state or "CREATED").upper()
    if state == "RETURNED" and assignment.assigned_grade is not None:
        return "graded"
    if assignment.manual_done or state in {"TURNED_IN", "RETURNED"}:
        return "turned_in"
    due_at = ensure_utc(assignment.due_at)
    if due_at is None:
        return "no_due_date"
    if due_at < now:
        return "missing"
    if due_at <= now + timedelta(hours=24):
        return "due_soon"
    return "upcoming"


async def _background_stale_widget_sync(
    session_factory,
    settings: Settings,
    user_id: int,
) -> None:
    try:
        async with session_factory() as session:
            user = await session.get(User, user_id)
            if user is None:
                return
            await sync_user_classroom(session, settings, user)
            try:
                await sync_user_gmail(session, settings, user)
            except Exception:
                logger.warning("Background widget Gmail sync skipped for user_id=%s", user_id)
    except Exception:
        logger.warning("Background widget Classroom sync failed for user_id=%s", user_id)


@router.get("/widget-summary")
async def get_widget_summary(
    request: Request,
    date: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
    semester: str | None = "current",
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Compact single-request payload powering Android home-screen widgets:
    Today's Classes + 1-Tap Attendance, Full Week Calendar, Next Deadlines, and 75% Attendance.
    """
    now_utc = utcnow()
    pref = (
        await session.execute(select(UserPreference).where(UserPreference.user_id == user.id))
    ).scalar_one_or_none()
    tz_offset_min = pref.timezone_offset_minutes if pref is not None else 330
    local_now = now_utc + timedelta(minutes=tz_offset_min)

    target_date = _parse_iso_date(date) if date else local_now.date()
    today_iso = target_date.strftime("%Y-%m-%d")
    monday = target_date - timedelta(days=target_date.weekday())
    week_dates = [monday + timedelta(days=offset) for offset in range(7)]
    week_start_iso = week_dates[0].strftime("%Y-%m-%d")
    week_end_iso = week_dates[6].strftime("%Y-%m-%d")

    mode, target_sem = await resolve_semester_filter(session, user.id, semester)

    # 1. Courses in scope
    course_stmt = select(Course).where(
        Course.user_id == user.id,
        Course.is_removed.is_(False),
    )
    course_stmt = _apply_course_semester_filter(course_stmt, mode, target_sem)
    all_courses = list((await session.execute(course_stmt)).scalars().all())
    course_by_id = {c.id: c for c in all_courses}
    academic_courses = sorted(
        [c for c in all_courses if c.source != "manual"],
        key=lambda c: c.name.lower(),
    )

    # 2. Timetable slots for active courses
    slot_stmt = (
        select(TimetableSlot, Course)
        .join(Course, TimetableSlot.course_id == Course.id)
        .where(TimetableSlot.user_id == user.id, Course.is_removed.is_(False))
    )
    slot_stmt = _apply_course_semester_filter(slot_stmt, mode, target_sem)
    slot_rows = (await session.execute(slot_stmt)).all()
    slots_by_dow: dict[int, list[tuple[TimetableSlot, Course]]] = {i: [] for i in range(7)}
    for slot, course in slot_rows:
        if 0 <= slot.day_of_week <= 6:
            slots_by_dow[slot.day_of_week].append((slot, course))

    # 3. Extra classes in the visible week
    extra_stmt = (
        select(ExtraClass, Course)
        .join(Course, ExtraClass.course_id == Course.id)
        .where(
            ExtraClass.user_id == user.id,
            ExtraClass.class_date >= week_start_iso,
            ExtraClass.class_date <= week_end_iso,
            Course.is_removed.is_(False),
        )
    )
    extra_stmt = _apply_course_semester_filter(extra_stmt, mode, target_sem)
    extra_rows = (await session.execute(extra_stmt)).all()
    extras_by_date: dict[str, list[tuple[ExtraClass, Course]]] = {}
    for extra, course in extra_rows:
        extras_by_date.setdefault(extra.class_date, []).append((extra, course))

    # 4. Holidays in the visible week
    holiday_rows = list(
        (
            await session.execute(
                select(AcademicHoliday).where(
                    AcademicHoliday.user_id == user.id,
                    AcademicHoliday.holiday_date >= week_start_iso,
                    AcademicHoliday.holiday_date <= week_end_iso,
                )
            )
        )
        .scalars()
        .all()
    )
    holiday_by_date = {row.holiday_date: row for row in holiday_rows}

    # 5. Attendance records (all records for active academic courses + week lookup)
    academic_ids = [c.id for c in academic_courses]
    all_att_rows: list[AttendanceRecord] = []
    if academic_ids:
        all_att_rows = list(
            (
                await session.execute(
                    select(AttendanceRecord).where(
                        AttendanceRecord.user_id == user.id,
                        AttendanceRecord.course_id.in_(academic_ids),
                    )
                )
            )
            .scalars()
            .all()
        )
    week_att_rows = [
        r for r in all_att_rows if week_start_iso <= r.class_date <= week_end_iso
    ]
    att_by_session_key = {r.session_key: r for r in week_att_rows}

    # 6. Assignments in scope
    assign_stmt = (
        select(Assignment, Course)
        .join(Course, Assignment.course_id == Course.id)
        .where(Assignment.user_id == user.id, Course.is_removed.is_(False))
    )
    assign_stmt = _apply_course_semester_filter(assign_stmt, mode, target_sem)
    assign_rows = (await session.execute(assign_stmt)).all()

    deadlines_by_local_date: dict[str, list[dict[str, Any]]] = {}
    pending_deadlines: list[tuple[int, datetime, dict[str, Any]]] = []

    for assign, course in assign_rows:
        derived = _derive_widget_assignment_status(assign, now_utc)
        due_utc = ensure_utc(assign.due_at)
        is_done = derived in {"turned_in", "graded"}
        item = {
            "id": assign.id,
            "course_id": course.id,
            "course_name": course.name,
            "course_color_index": course.color_index,
            "title": assign.title,
            "work_type": assign.work_type,
            "due_at": due_utc.isoformat() if due_utc else None,
            "has_due_time": assign.has_due_time,
            "derived_status": derived,
            "is_done": is_done,
        }
        if due_utc is not None:
            local_due_iso = (due_utc + timedelta(minutes=tz_offset_min)).date().strftime("%Y-%m-%d")
            if week_start_iso <= local_due_iso <= week_end_iso:
                deadlines_by_local_date.setdefault(local_due_iso, []).append(item)

        if derived in {"missing", "due_soon", "upcoming"} and due_utc is not None:
            priority = 0 if derived == "missing" else (1 if derived == "due_soon" else 2)
            pending_deadlines.append((priority, due_utc, item))

    pending_deadlines.sort(key=lambda entry: (entry[0], entry[1]))
    top_deadlines = [entry[2] for entry in pending_deadlines[:8]]

    # 7. Build 7-day Week Calendar + Today sessions
    week_days_payload: list[dict[str, Any]] = []
    today_payload: dict[str, Any] | None = None

    for day_obj in week_dates:
        iso = day_obj.strftime("%Y-%m-%d")
        dow = day_obj.weekday()
        hol = holiday_by_date.get(iso)
        day_sessions: list[dict[str, Any]] = []

        for slot, course in slots_by_dow.get(dow, []):
            skey = f"slot:{slot.id}:{iso}"
            rec = att_by_session_key.get(skey)
            day_sessions.append(
                {
                    "session_key": skey,
                    "kind": "regular",
                    "timetable_slot_id": slot.id,
                    "extra_class_id": None,
                    "course_id": course.id,
                    "course_name": course.name,
                    "course_color_index": course.color_index,
                    "start_time": slot.start_time,
                    "end_time": slot.end_time,
                    "duration_hours": slot.duration_hours,
                    "class_type": slot.class_type,
                    "room": slot.room or course.room,
                    "note": rec.note if rec else None,
                    "is_holiday_skipped": hol is not None,
                    "attendance_status": rec.status if rec else None,
                }
            )

        for extra, course in extras_by_date.get(iso, []):
            skey = f"extra:{extra.id}:{iso}"
            rec = att_by_session_key.get(skey)
            day_sessions.append(
                {
                    "session_key": skey,
                    "kind": "extra",
                    "timetable_slot_id": None,
                    "extra_class_id": extra.id,
                    "course_id": course.id,
                    "course_name": course.name,
                    "course_color_index": course.color_index,
                    "start_time": extra.start_time,
                    "end_time": extra.end_time,
                    "duration_hours": extra.duration_hours,
                    "class_type": extra.class_type,
                    "room": extra.room or course.room,
                    "note": (rec.note if rec and rec.note else extra.note),
                    "is_holiday_skipped": False,
                    "attendance_status": rec.status if rec else None,
                }
            )

        day_sessions.sort(key=lambda s: (s["start_time"], 0 if s["kind"] == "regular" else 1))
        visible_classes = [s for s in day_sessions if not s["is_holiday_skipped"]]

        day_deadlines = deadlines_by_local_date.get(iso, [])
        day_deadlines.sort(key=lambda d: (d["is_done"], d["due_at"] or ""))
        pending_count = sum(1 for d in day_deadlines if not d["is_done"])

        week_days_payload.append(
            {
                "date": iso,
                "day_of_week": dow,
                "day_short": DAY_SHORT_NAMES[dow],
                "day_number": day_obj.day,
                "is_today": iso == today_iso,
                "holiday": _serialize_holiday(hol) if hol else None,
                "classes": visible_classes,
                "deadlines": day_deadlines,
                "crunch_day": pending_count >= 2,
            }
        )

        if iso == today_iso:
            today_payload = {
                "date": iso,
                "day_of_week": dow,
                "day_name": DAY_NAMES[dow],
                "holiday": _serialize_holiday(hol) if hol else None,
                "sessions": day_sessions,
            }

    # 8. 75% Attendance summary sorted by risk (danger -> borderline -> safe -> none)
    att_by_course: dict[int, list[AttendanceRecord]] = {c.id: [] for c in academic_courses}
    for rec in all_att_rows:
        if rec.course_id in att_by_course:
            att_by_course[rec.course_id].append(rec)

    att_items: list[dict[str, Any]] = []
    total_sp = total_sa = total_sc = 0
    for course in academic_courses:
        crecs = att_by_course[course.id]
        sp = sum(1 for r in crecs if r.status == "present")
        sa = sum(1 for r in crecs if r.status == "absent")
        sc = sum(1 for r in crecs if r.status == "cancelled")
        total_sp += sp
        total_sa += sa
        total_sc += sc
        metrics = compute_attendance_metrics(
            sp, sa, sc, unit_singular="class", unit_plural="classes"
        )
        att_items.append(
            {
                "course_id": course.id,
                "course_name": course.name,
                "course_color_index": course.color_index,
                "by_sessions": metrics,
            }
        )

    status_rank = {"danger": 0, "borderline": 1, "safe": 2, "none": 3}
    att_items.sort(
        key=lambda item: (
            status_rank.get(item["by_sessions"]["status"], 4),
            item["by_sessions"]["percentage"]
            if item["by_sessions"]["percentage"] is not None
            else 999.0,
            item["course_name"].lower(),
        )
    )
    low_count = sum(1 for item in att_items if item["by_sessions"]["status"] == "danger")

    week_label = (
        f"{week_dates[0].strftime('%b %d')} – {week_dates[6].strftime('%b %d, %Y')}"
    )

    # Trigger a non-blocking background Classroom/Gmail refresh if data is stale (>25 min)
    # so 30-minute widget pings pull fresh assignments even if Render slept.
    last_synced = ensure_utc(user.last_synced_at)
    last_triggered = _WIDGET_SYNC_COOLDOWN.get(user.id)
    is_stale = last_synced is None or (now_utc - last_synced) >= timedelta(minutes=25)
    cooled_down = last_triggered is None or (now_utc - last_triggered) >= timedelta(minutes=25)
    if (
        is_stale
        and cooled_down
        and getattr(request.app.state, "run_post_login_sync", True)
        and settings.app_env != "test"
    ):
        _WIDGET_SYNC_COOLDOWN[user.id] = now_utc
        factory = getattr(request.app.state, "session_factory", None) or async_session_factory
        asyncio.create_task(_background_stale_widget_sync(factory, settings, user.id))

    return {
        "generated_at": now_utc.isoformat(),
        "today_date": today_iso,
        "timezone_offset_minutes": tz_offset_min,
        "current_semester": pref.current_semester if pref else None,
        "today": today_payload,
        "week": {
            "start_date": week_start_iso,
            "end_date": week_end_iso,
            "label": week_label,
            "days": week_days_payload,
        },
        "deadlines": top_deadlines,
        "attendance": {
            "overall_by_sessions": compute_attendance_metrics(
                total_sp, total_sa, total_sc, unit_singular="class", unit_plural="classes"
            ),
            "low_count": low_count,
            "courses": att_items,
        },
    }
