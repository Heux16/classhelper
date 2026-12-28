from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_settings, get_current_user, get_db_session
from app.config import Settings
from app.models import DEFAULT_SEMESTERS, User, UserPreference

router = APIRouter(prefix="/api/v1/preferences", tags=["preferences"])


class PreferencesUpdate(BaseModel):
    reminder_hours: list[int] | None = Field(default=None, max_length=6)
    notify_new_assignments: bool | None = None
    notify_deadline_changes: bool | None = None
    notify_announcements: bool | None = None
    notify_materials: bool | None = None
    notify_reminders: bool | None = None
    sync_interval_minutes: int | None = Field(default=None, ge=5, le=120)
    current_semester: str | None = None
    semesters: list[str] | None = Field(default=None, max_length=20)
    morning_brief_enabled: bool | None = None
    morning_brief_time: str | None = Field(default=None, pattern=r"^\d{2}:\d{2}$")
    attendance_nudge_enabled: bool | None = None
    attendance_nudge_time: str | None = Field(default=None, pattern=r"^\d{2}:\d{2}$")
    timezone_offset_minutes: int | None = Field(default=None, ge=-720, le=840)


def normalize_semester_label(raw: str | None) -> str | None:
    if raw is None:
        return None
    cleaned = " ".join(raw.split()).strip()
    if not cleaned:
        return None
    if len(cleaned) > 64:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Semester name must be 64 characters or fewer",
        )
    if cleaned.lower() in {"all", "current", "uncategorized"}:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"'{cleaned}' is a reserved filter keyword",
        )
    return cleaned


def normalize_semesters_list(raw: list[str]) -> list[str]:
    result: list[str] = []
    for item in raw:
        label = normalize_semester_label(item)
        if label is not None and label not in result:
            result.append(label)
        if len(result) >= 20:
            break
    return result


def _serialize_preferences(pref: UserPreference) -> dict[str, Any]:
    hours = sorted({int(h) for h in (pref.reminder_hours_json or []) if int(h) > 0}, reverse=True)
    semesters = (
        list(pref.semesters_json)
        if pref.semesters_json is not None
        else list(DEFAULT_SEMESTERS)
    )
    return {
        "reminder_hours": hours,
        "notify_new_assignments": pref.notify_new_assignments,
        "notify_deadline_changes": pref.notify_deadline_changes,
        "notify_announcements": pref.notify_announcements,
        "notify_materials": pref.notify_materials,
        "notify_reminders": pref.notify_reminders,
        "sync_interval_minutes": pref.sync_interval_minutes,
        "current_semester": pref.current_semester,
        "semesters": semesters,
        "morning_brief_enabled": pref.morning_brief_enabled,
        "morning_brief_time": pref.morning_brief_time or "08:15",
        "attendance_nudge_enabled": pref.attendance_nudge_enabled,
        "attendance_nudge_time": pref.attendance_nudge_time or "18:30",
        "timezone_offset_minutes": pref.timezone_offset_minutes,
    }


async def _get_or_create_pref(
    session: AsyncSession,
    user_id: int,
    settings: Settings,
) -> UserPreference:
    stmt = select(UserPreference).where(UserPreference.user_id == user_id)
    pref = (await session.execute(stmt)).scalar_one_or_none()
    if pref is None:
        pref = UserPreference(
            user_id=user_id,
            reminder_hours_json=[24, 2],
            sync_interval_minutes=max(5, min(120, settings.poll_interval_classroom_min)),
            semesters_json=list(DEFAULT_SEMESTERS),
        )
        session.add(pref)
        await session.commit()
        await session.refresh(pref)
    elif pref.semesters_json is None:
        pref.semesters_json = list(DEFAULT_SEMESTERS)
        await session.commit()
        await session.refresh(pref)
    return pref


async def ensure_semester_listed(
    session: AsyncSession,
    user_id: int,
    settings: Settings,
    semester_label: str,
) -> None:
    pref = await _get_or_create_pref(session, user_id, settings)
    existing = (
        list(pref.semesters_json)
        if pref.semesters_json is not None
        else list(DEFAULT_SEMESTERS)
    )
    if semester_label not in existing:
        pref.semesters_json = [*existing, semester_label][:20]


async def resolve_semester_filter(
    session: AsyncSession,
    user_id: int,
    semester_param: str | None,
) -> tuple[str, str | None]:
    """Resolve a query semester parameter into (mode, target_semester).

    mode is one of: 'all', 'uncategorized', 'match'.
    """
    if semester_param is not None:
        cleaned = semester_param.strip()
        lowered = cleaned.lower()
        if lowered == "all":
            return ("all", None)
        if lowered == "uncategorized":
            return ("uncategorized", None)
        if cleaned and lowered != "current":
            return ("match", cleaned)

    stmt = select(UserPreference.current_semester).where(UserPreference.user_id == user_id)
    current_sem = (await session.execute(stmt)).scalar_one_or_none()
    if current_sem:
        return ("match", current_sem)
    return ("all", None)


@router.get("")
async def get_preferences(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    pref = await _get_or_create_pref(session, user.id, settings)
    return _serialize_preferences(pref)


@router.patch("")
async def update_preferences(
    payload: PreferencesUpdate,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    pref = await _get_or_create_pref(session, user.id, settings)

    if payload.reminder_hours is not None:
        cleaned: list[int] = []
        for h in payload.reminder_hours:
            if h < 1 or h > 168:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="Reminder windows must be between 1 and 168 hours",
                )
            if h not in cleaned:
                cleaned.append(h)
        cleaned.sort(reverse=True)
        pref.reminder_hours_json = cleaned

    if payload.notify_new_assignments is not None:
        pref.notify_new_assignments = payload.notify_new_assignments
    if payload.notify_deadline_changes is not None:
        pref.notify_deadline_changes = payload.notify_deadline_changes
    if payload.notify_announcements is not None:
        pref.notify_announcements = payload.notify_announcements
    if payload.notify_materials is not None:
        pref.notify_materials = payload.notify_materials
    if payload.notify_reminders is not None:
        pref.notify_reminders = payload.notify_reminders
    if payload.sync_interval_minutes is not None:
        pref.sync_interval_minutes = payload.sync_interval_minutes

    for time_field in ("morning_brief_time", "attendance_nudge_time"):
        raw_t = getattr(payload, time_field)
        if raw_t is not None:
            hh, mm = map(int, raw_t.split(":"))
            if not (0 <= hh <= 23 and 0 <= mm <= 59):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Invalid clock time for {time_field}",
                )
            setattr(pref, time_field, f"{hh:02d}:{mm:02d}")

    if payload.morning_brief_enabled is not None:
        pref.morning_brief_enabled = payload.morning_brief_enabled
    if payload.attendance_nudge_enabled is not None:
        pref.attendance_nudge_enabled = payload.attendance_nudge_enabled
    if payload.timezone_offset_minutes is not None:
        pref.timezone_offset_minutes = payload.timezone_offset_minutes

    if "semesters" in payload.model_fields_set and payload.semesters is not None:
        pref.semesters_json = normalize_semesters_list(payload.semesters)

    if "current_semester" in payload.model_fields_set:
        norm_current = normalize_semester_label(payload.current_semester)
        pref.current_semester = norm_current
        if norm_current is not None:
            current_list = (
                list(pref.semesters_json)
                if pref.semesters_json is not None
                else list(DEFAULT_SEMESTERS)
            )
            if norm_current not in current_list:
                pref.semesters_json = [*current_list, norm_current][:20]

    await session.commit()
    await session.refresh(pref)
    return _serialize_preferences(pref)
