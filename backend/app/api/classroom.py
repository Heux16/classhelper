from __future__ import annotations

from datetime import datetime, timedelta, timezone
import logging
import uuid
import zlib
from typing import Any, Literal

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_settings, get_current_user, get_db_session
from app.api.preferences import (
    ensure_semester_listed,
    normalize_semester_label,
    resolve_semester_filter,
)
from app.config import Settings
from app.database import ensure_utc, utcnow
from app.models import (
    Announcement,
    Assignment,
    AttendanceRecord,
    Course,
    CourseMaterial,
    ExtraClass,
    GmailProcessedMessage,
    Notification,
    TimetableSlot,
    User,
    UserPreference,
)
from app.services.gmail_sync_service import sync_user_gmail
from app.services.sync_service import sync_user_classroom

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1", tags=["classroom"])


class CourseUpdate(BaseModel):
    is_muted: bool | None = None
    semester: str | None = None


class BulkSemesterUpdate(BaseModel):
    course_ids: list[int]
    semester: str | None = None


class BulkCourseIds(BaseModel):
    course_ids: list[int]


class CourseRestoreRequest(BaseModel):
    semester: str | None = None


class AssignmentPatch(BaseModel):
    is_done: bool | None = None
    due_at: str | None = None
    has_due_time: bool | None = None
    title: str | None = None


class ManualAssignmentCreate(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    course_id: int | None = None
    work_type: Literal["EXAM", "QUIZ", "LAB", "VIVA", "PERSONAL", "ASSIGNMENT"] = "EXAM"
    due_at: str | None = None
    has_due_time: bool = True
    description: str | None = Field(default=None, max_length=4000)


class AssignmentReclassify(BaseModel):
    target: Literal["material", "announcement"]


async def _purge_courses(
    session: AsyncSession,
    user_id: int,
    courses: list[Course],
) -> int:
    if not courses:
        return 0
    course_ids = [c.id for c in courses]
    for course in courses:
        course.is_removed = True
        course.semester = None

    await session.execute(
        delete(Assignment).where(
            Assignment.user_id == user_id,
            Assignment.course_id.in_(course_ids),
        )
    )
    await session.execute(
        delete(Announcement).where(
            Announcement.user_id == user_id,
            Announcement.course_id.in_(course_ids),
        )
    )
    await session.execute(
        delete(CourseMaterial).where(
            CourseMaterial.user_id == user_id,
            CourseMaterial.course_id.in_(course_ids),
        )
    )
    await session.execute(
        delete(Notification).where(
            Notification.user_id == user_id,
            Notification.course_id.in_(course_ids),
        )
    )
    await session.execute(
        delete(GmailProcessedMessage).where(
            GmailProcessedMessage.user_id == user_id,
            GmailProcessedMessage.course_id.in_(course_ids),
        )
    )
    await session.execute(
        delete(AttendanceRecord).where(
            AttendanceRecord.user_id == user_id,
            AttendanceRecord.course_id.in_(course_ids),
        )
    )
    await session.execute(
        delete(ExtraClass).where(
            ExtraClass.user_id == user_id,
            ExtraClass.course_id.in_(course_ids),
        )
    )
    await session.execute(
        delete(TimetableSlot).where(
            TimetableSlot.user_id == user_id,
            TimetableSlot.course_id.in_(course_ids),
        )
    )
    return len(courses)


def _apply_course_semester_filter(stmt, mode: str, target_semester: str | None):
    if mode == "uncategorized":
        return stmt.where(Course.semester.is_(None))
    if mode == "match":
        return stmt.where(Course.semester == target_semester)
    return stmt


def _compute_derived_status(
    assignment: Assignment,
    now: datetime,
) -> str:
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


def _serialize_assignment(
    assignment: Assignment,
    course: Course,
    now: datetime,
) -> dict[str, Any]:
    due_at = ensure_utc(assignment.due_at)
    created_at = ensure_utc(assignment.google_creation_time or assignment.first_seen_at)
    updated_at = ensure_utc(assignment.google_update_time or assignment.updated_at)
    return {
        "id": assignment.id,
        "course_id": course.id,
        "course_name": course.name,
        "course_section": course.section,
        "course_color_index": course.color_index,
        "course_semester": course.semester,
        "source": assignment.source,
        "google_coursework_id": assignment.google_coursework_id,
        "title": assignment.title,
        "description": assignment.description,
        "work_type": assignment.work_type,
        "alternate_link": assignment.alternate_link or course.alternate_link,
        "max_points": assignment.max_points,
        "due_at": due_at.isoformat() if due_at else None,
        "has_due_time": assignment.has_due_time,
        "manual_done": assignment.manual_done,
        "user_edited_due": assignment.user_edited_due,
        "submission_state": assignment.submission_state,
        "late": assignment.late,
        "assigned_grade": assignment.assigned_grade,
        "derived_status": _compute_derived_status(assignment, now),
        "attachments": assignment.attachments_json or [],
        "created_at": created_at.isoformat() if created_at else None,
        "updated_at": updated_at.isoformat() if updated_at else None,
    }


@router.post("/sync")
async def trigger_sync(
    request: Request,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    client = getattr(request.app.state, "classroom_client", None)
    gmail_client = getattr(request.app.state, "gmail_client", None)
    try:
        stats = await sync_user_classroom(session, settings, user, client=client)
    except httpx.HTTPStatusError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Google Classroom returned HTTP {exc.response.status_code}. Please try again.",
        ) from exc
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(exc),
        ) from exc

    try:
        gmail_stats = await sync_user_gmail(
            session,
            settings,
            user,
            gmail_client=gmail_client,
        )
        if not gmail_stats.get("skipped"):
            stats["new_assignments"] += int(gmail_stats.get("new_assignments", 0))
            stats["new_announcements"] += int(gmail_stats.get("new_announcements", 0))
            stats["new_materials"] += int(gmail_stats.get("new_materials", 0))
            stats["reminders_sent"] += int(gmail_stats.get("reminders_sent", 0))
            stats["gmail_subjects"] = int(gmail_stats.get("gmail_subjects", 0))
    except Exception:
        logger.warning("Gmail sync during /sync failed for user_id=%s", user.id, exc_info=True)

    return stats


@router.get("/courses")
async def list_courses(
    semester: str = Query("all"),
    include_removed: bool = False,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, list[dict[str, Any]]]:
    mode, target_sem = await resolve_semester_filter(session, user.id, semester)
    base_stmt = select(Course).where(Course.user_id == user.id)
    if not include_removed:
        base_stmt = base_stmt.where(Course.is_removed.is_(False))
    course_stmt = _apply_course_semester_filter(base_stmt, mode, target_sem).order_by(
        Course.name.asc()
    )
    courses = (await session.execute(course_stmt)).scalars().all()
    assignments = (
        (await session.execute(select(Assignment).where(Assignment.user_id == user.id)))
        .scalars()
        .all()
    )
    announcements = (
        (await session.execute(select(Announcement).where(Announcement.user_id == user.id)))
        .scalars()
        .all()
    )
    materials = (
        (await session.execute(select(CourseMaterial).where(CourseMaterial.user_id == user.id)))
        .scalars()
        .all()
    )

    now = utcnow()
    stats_by_course: dict[int, dict[str, int]] = {}
    for c in courses:
        stats_by_course[c.id] = {
            "active_assignments": 0,
            "missing_assignments": 0,
            "turned_in_assignments": 0,
            "announcements": 0,
            "materials": 0,
        }

    for a in assignments:
        bucket = stats_by_course.get(a.course_id)
        if bucket is None:
            continue
        derived = _compute_derived_status(a, now)
        if derived in {"turned_in", "graded"}:
            bucket["turned_in_assignments"] += 1
        else:
            bucket["active_assignments"] += 1
            if derived == "missing":
                bucket["missing_assignments"] += 1

    for ann in announcements:
        if ann.course_id in stats_by_course:
            stats_by_course[ann.course_id]["announcements"] += 1

    for mat in materials:
        if mat.course_id in stats_by_course:
            stats_by_course[mat.course_id]["materials"] += 1

    items = []
    for c in courses:
        c_stats = stats_by_course[c.id]
        items.append(
            {
                "id": c.id,
                "google_course_id": c.google_course_id,
                "name": c.name,
                "section": c.section,
                "room": c.room,
                "alternate_link": c.alternate_link,
                "course_state": c.course_state,
                "color_index": c.color_index,
                "semester": c.semester,
                "source": c.source,
                "faculty_email": c.faculty_email,
                "subject_keywords": c.subject_keywords,
                "is_muted": c.is_muted,
                "is_removed": c.is_removed,
                **c_stats,
            }
        )
    return {"items": items}


@router.post("/courses/bulk-semester")
async def bulk_assign_semester(
    payload: BulkSemesterUpdate,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    norm_sem = normalize_semester_label(payload.semester)
    if not payload.course_ids:
        return {"updated": 0, "semester": norm_sem}

    stmt = select(Course).where(
        Course.user_id == user.id,
        Course.id.in_(payload.course_ids),
        Course.is_removed.is_(False),
    )
    courses = (await session.execute(stmt)).scalars().all()
    for course in courses:
        course.semester = norm_sem

    if norm_sem is not None and courses:
        await ensure_semester_listed(session, user.id, settings, norm_sem)

    await session.commit()
    return {"updated": len(courses), "semester": norm_sem}


@router.post("/courses/bulk-delete")
async def bulk_delete_courses(
    payload: BulkCourseIds,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    if not payload.course_ids:
        return {"deleted": 0}

    stmt = select(Course).where(
        Course.user_id == user.id,
        Course.id.in_(payload.course_ids),
        Course.is_removed.is_(False),
    )
    courses = list((await session.execute(stmt)).scalars().all())
    deleted_count = await _purge_courses(session, user.id, courses)
    await session.commit()
    return {"deleted": deleted_count}


@router.delete("/courses/{course_id}")
async def delete_course(
    course_id: int,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    stmt = select(Course).where(Course.id == course_id, Course.user_id == user.id)
    course = (await session.execute(stmt)).scalar_one_or_none()
    if course is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Course not found")

    await _purge_courses(session, user.id, [course])
    await session.commit()
    return {"deleted": 1, "id": course_id}


@router.post("/courses/{course_id}/restore")
async def restore_course(
    course_id: int,
    request: Request,
    payload: CourseRestoreRequest | None = Body(default=None),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    stmt = select(Course).where(Course.id == course_id, Course.user_id == user.id)
    course = (await session.execute(stmt)).scalar_one_or_none()
    if course is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Course not found")

    course.is_removed = False
    if payload is not None and "semester" in payload.model_fields_set:
        norm_sem = normalize_semester_label(payload.semester)
        course.semester = norm_sem
        if norm_sem is not None:
            await ensure_semester_listed(session, user.id, settings, norm_sem)

    await session.commit()

    client = getattr(request.app.state, "classroom_client", None)
    try:
        await sync_user_classroom(
            session,
            settings,
            user,
            client=client,
            dispatch_push=False,
            suppress_notifications_for_course_ids={course.id},
        )
    except Exception:
        logger.warning("Post-restore sync skipped for course_id=%s", course.id)

    await session.refresh(course)
    return {
        "id": course.id,
        "name": course.name,
        "is_removed": course.is_removed,
        "semester": course.semester,
    }


@router.patch("/courses/{course_id}")
async def update_course(
    course_id: int,
    payload: CourseUpdate,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    stmt = select(Course).where(Course.id == course_id, Course.user_id == user.id)
    course = (await session.execute(stmt)).scalar_one_or_none()
    if course is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Course not found")

    if "is_muted" in payload.model_fields_set and payload.is_muted is not None:
        course.is_muted = payload.is_muted

    if "semester" in payload.model_fields_set:
        norm_sem = normalize_semester_label(payload.semester)
        course.semester = norm_sem
        if norm_sem is not None:
            await ensure_semester_listed(session, user.id, settings, norm_sem)

    await session.commit()
    return {
        "id": course.id,
        "name": course.name,
        "is_muted": course.is_muted,
        "semester": course.semester,
    }


@router.get("/assignments")
async def list_assignments(
    course_id: int | None = None,
    semester: str | None = None,
    status_filter: str = Query("all", alias="status"),
    search: str | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, list[dict[str, Any]]]:
    stmt = (
        select(Assignment, Course)
        .join(Course, Assignment.course_id == Course.id)
        .where(Assignment.user_id == user.id, Course.is_removed.is_(False))
    )
    if course_id is not None:
        stmt = stmt.where(Assignment.course_id == course_id)
    else:
        mode, target_sem = await resolve_semester_filter(session, user.id, semester)
        stmt = _apply_course_semester_filter(stmt, mode, target_sem)

    rows = (await session.execute(stmt)).all()
    now = utcnow()
    query_text = (search or "").strip().lower()
    normalized_filter = status_filter.strip().lower()

    results: list[dict[str, Any]] = []
    for assignment, course in rows:
        if query_text:
            haystack = " ".join(
                [assignment.title or "", assignment.description or "", course.name or ""]
            ).lower()
            if query_text not in haystack:
                continue

        derived = _compute_derived_status(assignment, now)
        if normalized_filter == "active" and derived not in {
            "missing",
            "due_soon",
            "upcoming",
            "no_due_date",
        }:
            continue
        if normalized_filter == "missing" and derived != "missing":
            continue
        if normalized_filter == "upcoming" and derived not in {"due_soon", "upcoming"}:
            continue
        if normalized_filter == "turned_in" and derived not in {"turned_in", "graded"}:
            continue

        results.append(_serialize_assignment(assignment, course, now))

    def _sort_key(item: dict[str, Any]) -> tuple[int, float, str]:
        derived = item["derived_status"]
        due_raw = item["due_at"]
        due_ts = datetime.fromisoformat(due_raw).timestamp() if due_raw else float("inf")
        if derived == "missing":
            return (0, due_ts, item["title"].lower())
        if derived in {"due_soon", "upcoming"}:
            return (1, due_ts, item["title"].lower())
        if derived == "no_due_date":
            return (2, 0.0, item["title"].lower())
        return (3, -due_ts if due_raw else 0.0, item["title"].lower())

    results.sort(key=_sort_key)
    return {"items": results}


@router.post("/assignments")
async def create_manual_assignment(
    payload: ManualAssignmentCreate,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    cleaned_title = " ".join(payload.title.split()).strip()
    if not cleaned_title:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Task title is required",
        )

    course: Course | None = None
    if payload.course_id is not None:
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
    else:
        current_sem = (
            await session.execute(
                select(UserPreference.current_semester).where(UserPreference.user_id == user.id)
            )
        ).scalar_one_or_none()
        sem_slug = (current_sem or "general").lower().replace(" ", "-")
        personal_gid = f"manual:personal:{sem_slug}"
        course = (
            await session.execute(
                select(Course).where(
                    Course.user_id == user.id,
                    Course.google_course_id == personal_gid,
                )
            )
        ).scalar_one_or_none()
        if course is None:
            course = Course(
                user_id=user.id,
                google_course_id=personal_gid,
                name="Personal & College",
                section="Manual tasks",
                source="manual",
                semester=current_sem,
                color_index=zlib.crc32(personal_gid.encode("utf-8")) % 6,
            )
            session.add(course)
            await session.flush()
        elif course.is_removed:
            course.is_removed = False
            course.semester = current_sem

    due_dt: datetime | None = None
    if payload.due_at is not None and payload.due_at.strip():
        try:
            parsed = datetime.fromisoformat(payload.due_at.strip().replace("Z", "+00:00"))
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Invalid deadline timestamp format",
            ) from exc
        if parsed.tzinfo is None:
            due_dt = parsed.replace(tzinfo=timezone.utc)
        else:
            due_dt = parsed.astimezone(timezone.utc)

    now_ts = utcnow()
    cleaned_desc = (payload.description or "").strip() or None
    assignment = Assignment(
        user_id=user.id,
        course_id=course.id,
        google_coursework_id=f"manual:{uuid.uuid4().hex[:12]}",
        title=cleaned_title[:512],
        description=cleaned_desc,
        source="manual",
        work_type=payload.work_type,
        alternate_link=None,
        due_at=due_dt,
        has_due_time=bool(payload.has_due_time) if due_dt is not None else False,
        manual_done=False,
        user_edited_due=True,
        submission_state="CREATED",
        google_creation_time=now_ts,
        google_update_time=now_ts,
    )
    session.add(assignment)
    await session.commit()
    await session.refresh(assignment)
    return _serialize_assignment(assignment, course, utcnow())


@router.delete("/assignments/{assignment_id}")
async def delete_manual_assignment(
    assignment_id: int,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    assignment = (
        await session.execute(
            select(Assignment).where(
                Assignment.id == assignment_id,
                Assignment.user_id == user.id,
            )
        )
    ).scalar_one_or_none()
    if assignment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")
    if assignment.source != "manual":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only manually added tasks can be deleted.",
        )

    await session.execute(
        delete(Notification).where(
            Notification.user_id == user.id,
            Notification.entity_type == "assignment",
            Notification.entity_id == assignment.id,
        )
    )
    await session.delete(assignment)
    await session.commit()
    return {"deleted": True, "id": assignment_id}


@router.patch("/assignments/{assignment_id}")
async def update_assignment(
    assignment_id: int,
    payload: AssignmentPatch,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    stmt = (
        select(Assignment, Course)
        .join(Course, Assignment.course_id == Course.id)
        .where(
            Assignment.id == assignment_id,
            Assignment.user_id == user.id,
            Course.is_removed.is_(False),
        )
    )
    row = (await session.execute(stmt)).first()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    assignment, course = row

    if "is_done" in payload.model_fields_set and payload.is_done is not None:
        assignment.manual_done = bool(payload.is_done)
        if assignment.source in {"gmail", "manual"}:
            assignment.submission_state = "TURNED_IN" if payload.is_done else "CREATED"

    if "due_at" in payload.model_fields_set:
        raw_due = payload.due_at
        if raw_due is None or not raw_due.strip():
            assignment.due_at = None
            assignment.has_due_time = False
        else:
            try:
                parsed = datetime.fromisoformat(raw_due.strip().replace("Z", "+00:00"))
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="Invalid deadline timestamp format",
                ) from exc
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            else:
                parsed = parsed.astimezone(timezone.utc)
            assignment.due_at = parsed
            if "has_due_time" in payload.model_fields_set and payload.has_due_time is not None:
                assignment.has_due_time = bool(payload.has_due_time)
            else:
                assignment.has_due_time = True
        assignment.user_edited_due = True

    if "title" in payload.model_fields_set and payload.title is not None:
        cleaned_title = " ".join(payload.title.split()).strip()
        if cleaned_title:
            assignment.title = cleaned_title[:512]

    await session.commit()
    await session.refresh(assignment)
    return _serialize_assignment(assignment, course, utcnow())


@router.post("/assignments/{assignment_id}/reclassify")
async def reclassify_assignment(
    assignment_id: int,
    payload: AssignmentReclassify,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    stmt = (
        select(Assignment, Course)
        .join(Course, Assignment.course_id == Course.id)
        .where(
            Assignment.id == assignment_id,
            Assignment.user_id == user.id,
            Course.is_removed.is_(False),
        )
    )
    row = (await session.execute(stmt)).first()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    assignment, course = row

    if payload.target == "material":
        mat_gid = assignment.google_coursework_id
        existing_mat = (
            await session.execute(
                select(CourseMaterial.id).where(
                    CourseMaterial.user_id == user.id,
                    CourseMaterial.google_material_id == mat_gid,
                )
            )
        ).scalar_one_or_none()
        if existing_mat is not None:
            mat_gid = f"reclass:{assignment.id}:{mat_gid}"

        new_row: CourseMaterial | Announcement = CourseMaterial(
            user_id=user.id,
            course_id=course.id,
            google_material_id=mat_gid,
            title=assignment.title,
            description=assignment.description,
            alternate_link=assignment.alternate_link,
            attachments_json=assignment.attachments_json,
            google_creation_time=assignment.google_creation_time,
            google_update_time=assignment.google_update_time,
        )
    else:
        ann_gid = assignment.google_coursework_id
        existing_ann = (
            await session.execute(
                select(Announcement.id).where(
                    Announcement.user_id == user.id,
                    Announcement.google_announcement_id == ann_gid,
                )
            )
        ).scalar_one_or_none()
        if existing_ann is not None:
            ann_gid = f"reclass:{assignment.id}:{ann_gid}"

        title_clean = (assignment.title or "").strip()
        desc_clean = (assignment.description or "").strip()
        if (
            desc_clean
            and title_clean
            and desc_clean != title_clean
            and not desc_clean.startswith(title_clean)
        ):
            ann_text = f"{title_clean}\n\n{desc_clean}"
        else:
            ann_text = desc_clean or title_clean or "Faculty update"

        new_row = Announcement(
            user_id=user.id,
            course_id=course.id,
            google_announcement_id=ann_gid,
            text=ann_text,
            alternate_link=assignment.alternate_link,
            attachments_json=assignment.attachments_json,
            google_creation_time=assignment.google_creation_time,
            google_update_time=assignment.google_update_time,
        )

    session.add(new_row)
    await session.flush()

    await session.execute(
        delete(Notification).where(
            Notification.user_id == user.id,
            Notification.entity_type == "assignment",
            Notification.entity_id == assignment.id,
        )
    )

    gmail_prefix = f"gmail:{course.id}:"
    if assignment.google_coursework_id.startswith(gmail_prefix):
        msg_id = assignment.google_coursework_id[len(gmail_prefix) :]
        processed = (
            await session.execute(
                select(GmailProcessedMessage).where(
                    GmailProcessedMessage.user_id == user.id,
                    GmailProcessedMessage.course_id == course.id,
                    GmailProcessedMessage.gmail_message_id == msg_id,
                )
            )
        ).scalar_one_or_none()
        if processed is not None:
            processed.classification = payload.target

    await session.delete(assignment)
    await session.commit()
    return {"ok": True, "target": payload.target, "new_id": new_row.id}


@router.get("/announcements")
async def list_announcements(
    course_id: int | None = None,
    semester: str | None = None,
    search: str | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, list[dict[str, Any]]]:
    stmt = (
        select(Announcement, Course)
        .join(Course, Announcement.course_id == Course.id)
        .where(Announcement.user_id == user.id, Course.is_removed.is_(False))
    )
    if course_id is not None:
        stmt = stmt.where(Announcement.course_id == course_id)
    else:
        mode, target_sem = await resolve_semester_filter(session, user.id, semester)
        stmt = _apply_course_semester_filter(stmt, mode, target_sem)

    rows = (await session.execute(stmt)).all()
    query_text = (search or "").strip().lower()

    items: list[dict[str, Any]] = []
    for ann, course in rows:
        if query_text:
            haystack = f"{ann.text} {course.name}".lower()
            if query_text not in haystack:
                continue
        posted_at = ensure_utc(ann.google_creation_time or ann.first_seen_at)
        items.append(
            {
                "id": ann.id,
                "course_id": course.id,
                "course_name": course.name,
                "course_section": course.section,
                "course_color_index": course.color_index,
                "course_semester": course.semester,
                "text": ann.text,
                "alternate_link": ann.alternate_link or course.alternate_link,
                "attachments": ann.attachments_json or [],
                "posted_at": posted_at.isoformat() if posted_at else None,
            }
        )

    items.sort(key=lambda x: x["posted_at"] or "", reverse=True)
    return {"items": items}


@router.get("/materials")
async def list_materials(
    course_id: int | None = None,
    semester: str | None = None,
    search: str | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, list[dict[str, Any]]]:
    stmt = (
        select(CourseMaterial, Course)
        .join(Course, CourseMaterial.course_id == Course.id)
        .where(CourseMaterial.user_id == user.id, Course.is_removed.is_(False))
    )
    if course_id is not None:
        stmt = stmt.where(CourseMaterial.course_id == course_id)
    else:
        mode, target_sem = await resolve_semester_filter(session, user.id, semester)
        stmt = _apply_course_semester_filter(stmt, mode, target_sem)

    rows = (await session.execute(stmt)).all()
    query_text = (search or "").strip().lower()

    items: list[dict[str, Any]] = []
    for mat, course in rows:
        if query_text:
            haystack = f"{mat.title} {mat.description or ''} {course.name}".lower()
            if query_text not in haystack:
                continue
        posted_at = ensure_utc(mat.google_creation_time or mat.first_seen_at)
        items.append(
            {
                "id": mat.id,
                "course_id": course.id,
                "course_name": course.name,
                "course_section": course.section,
                "course_color_index": course.color_index,
                "course_semester": course.semester,
                "title": mat.title,
                "description": mat.description,
                "alternate_link": mat.alternate_link or course.alternate_link,
                "attachments": mat.attachments_json or [],
                "posted_at": posted_at.isoformat() if posted_at else None,
            }
        )

    items.sort(key=lambda x: x["posted_at"] or "", reverse=True)
    return {"items": items}
