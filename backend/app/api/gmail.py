from __future__ import annotations

import asyncio
import logging
import uuid
import zlib
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_settings, get_current_user, get_db_session
from app.api.preferences import ensure_semester_listed, normalize_semester_label
from app.config import Settings
from app.database import async_session_factory
from app.models import (
    Announcement,
    Assignment,
    Course,
    CourseMaterial,
    GmailProcessedMessage,
    Notification,
    OAuthToken,
    User,
)
from app.services.gmail_client import discover_recent_senders, get_gmail_client
from app.services.gmail_sync_service import sync_user_gmail
from app.services.google_auth import get_valid_access_token, has_gmail_scope

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/gmail", tags=["gmail"])


class GmailSubjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    faculty_email: str = Field(min_length=3, max_length=320)
    semester: str | None = None
    subject_keywords: str | None = Field(default=None, max_length=255)


class GmailSubjectUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    faculty_email: str | None = Field(default=None, min_length=3, max_length=320)
    semester: str | None = None
    subject_keywords: str | None = Field(default=None, max_length=255)
    is_muted: bool | None = None


def _normalize_faculty_emails(raw: str) -> str:
    emails: list[str] = []
    for part in raw.split(","):
        cleaned = part.strip().lower()
        if not cleaned:
            continue
        if "@" not in cleaned or "." not in cleaned.split("@", 1)[-1]:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Invalid faculty email address: {part.strip()}",
            )
        if cleaned not in emails:
            emails.append(cleaned)
    if not emails:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Enter at least one faculty email address",
        )
    return ", ".join(emails)


@router.get("/status")
async def get_gmail_status(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    token_row = (
        await session.execute(select(OAuthToken).where(OAuthToken.user_id == user.id))
    ).scalar_one_or_none()
    count = int(
        (
            await session.execute(
                select(func.count(Course.id)).where(
                    Course.user_id == user.id,
                    Course.source == "gmail",
                    Course.is_removed.is_(False),
                )
            )
        ).scalar_one()
        or 0
    )
    return {
        "connected": has_gmail_scope(token_row, settings),
        "subjects_count": count,
    }


@router.get("/discover-senders")
async def discover_senders(
    request: Request,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, list[dict[str, Any]]]:
    token_row = (
        await session.execute(select(OAuthToken).where(OAuthToken.user_id == user.id))
    ).scalar_one_or_none()
    if not has_gmail_scope(token_row, settings):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Gmail read permission not granted yet. Reconnect Google to allow Gmail access.",
        )

    client = getattr(request.app.state, "gmail_client", None) or get_gmail_client(settings)
    try:
        access_token = await get_valid_access_token(session, settings, user.id)
        items = await discover_recent_senders(client, access_token)
        return {"items": items}
    except httpx.HTTPStatusError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Gmail returned HTTP {exc.response.status_code}. Check that Gmail API is enabled and access is granted.",
        ) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc)) from exc


async def _background_gmail_sync(
    session_factory,
    settings: Settings,
    user_id: int,
    target_course_ids: set[int],
    gmail_client=None,
) -> None:
    try:
        async with session_factory() as bg_session:
            user = await bg_session.get(User, user_id)
            if user is None:
                return
            await sync_user_gmail(
                bg_session,
                settings,
                user,
                gmail_client=gmail_client,
                dispatch_push=False,
                target_course_ids=target_course_ids,
            )
    except Exception:
        logger.warning(
            "Background Gmail sync failed for new subject(s) %s",
            target_course_ids,
            exc_info=True,
        )


@router.post("/subjects")
async def create_gmail_subject(
    payload: GmailSubjectCreate,
    request: Request,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    name = " ".join(payload.name.split()).strip()
    if not name:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Subject name is required",
        )

    faculty_email = _normalize_faculty_emails(payload.faculty_email)
    norm_sem = normalize_semester_label(payload.semester)
    keywords = (
        ", ".join(kw.strip() for kw in payload.subject_keywords.split(",") if kw.strip())
        if payload.subject_keywords
        else None
    )

    gid = f"gmail:{uuid.uuid4().hex[:12]}"
    course = Course(
        user_id=user.id,
        google_course_id=gid,
        name=name,
        section=f"Gmail · {faculty_email}",
        source="gmail",
        faculty_email=faculty_email,
        subject_keywords=keywords,
        semester=norm_sem,
        color_index=zlib.crc32(gid.encode("utf-8")) % 6,
    )
    session.add(course)
    if norm_sem is not None:
        await ensure_semester_listed(session, user.id, settings, norm_sem)
    await session.commit()
    await session.refresh(course)

    gmail_client = getattr(request.app.state, "gmail_client", None)
    run_async_bg = getattr(request.app.state, "run_post_login_sync", True)
    sync_stats: dict[str, Any]
    if run_async_bg:
        factory = getattr(request.app.state, "session_factory", None) or async_session_factory
        asyncio.create_task(
            _background_gmail_sync(
                factory,
                settings,
                user.id,
                {course.id},
                gmail_client=gmail_client,
            )
        )
        sync_stats = {"queued": True, "skipped": False}
    else:
        sync_stats = {"skipped": True}
        try:
            sync_stats = await sync_user_gmail(
                session,
                settings,
                user,
                gmail_client=gmail_client,
                dispatch_push=False,
                target_course_ids={course.id},
            )
        except Exception:
            logger.warning(
                "Initial Gmail sync failed for new subject id=%s", course.id, exc_info=True
            )

    return {
        "course": {
            "id": course.id,
            "google_course_id": course.google_course_id,
            "name": course.name,
            "section": course.section,
            "source": course.source,
            "faculty_email": course.faculty_email,
            "subject_keywords": course.subject_keywords,
            "semester": course.semester,
            "is_muted": course.is_muted,
            "is_removed": course.is_removed,
            "color_index": course.color_index,
        },
        "sync": sync_stats,
    }


@router.patch("/subjects/{course_id}")
async def update_gmail_subject(
    course_id: int,
    payload: GmailSubjectUpdate,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    stmt = select(Course).where(
        Course.id == course_id,
        Course.user_id == user.id,
        Course.source == "gmail",
    )
    course = (await session.execute(stmt)).scalar_one_or_none()
    if course is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Gmail subject not found")

    if "name" in payload.model_fields_set and payload.name is not None:
        cleaned = " ".join(payload.name.split()).strip()
        if cleaned:
            course.name = cleaned
    if "faculty_email" in payload.model_fields_set and payload.faculty_email is not None:
        course.faculty_email = _normalize_faculty_emails(payload.faculty_email)
        course.section = f"Gmail · {course.faculty_email}"
    if "subject_keywords" in payload.model_fields_set:
        course.subject_keywords = (
            ", ".join(kw.strip() for kw in payload.subject_keywords.split(",") if kw.strip())
            if payload.subject_keywords
            else None
        )
    if "semester" in payload.model_fields_set:
        norm_sem = normalize_semester_label(payload.semester)
        course.semester = norm_sem
        if norm_sem is not None:
            await ensure_semester_listed(session, user.id, settings, norm_sem)
    if "is_muted" in payload.model_fields_set and payload.is_muted is not None:
        course.is_muted = payload.is_muted

    await session.commit()
    await session.refresh(course)
    return {
        "id": course.id,
        "name": course.name,
        "source": course.source,
        "faculty_email": course.faculty_email,
        "subject_keywords": course.subject_keywords,
        "semester": course.semester,
        "is_muted": course.is_muted,
    }


@router.post("/sync")
async def trigger_gmail_sync(
    request: Request,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    client = getattr(request.app.state, "gmail_client", None)
    try:
        return await sync_user_gmail(session, settings, user, gmail_client=client)
    except httpx.HTTPStatusError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Gmail returned HTTP {exc.response.status_code}. Please try again.",
        ) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc)) from exc


@router.post("/subjects/{course_id}/rescan")
async def rescan_gmail_subject(
    course_id: int,
    request: Request,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    course = (
        await session.execute(
            select(Course).where(
                Course.id == course_id,
                Course.user_id == user.id,
                Course.source == "gmail",
                Course.is_removed.is_(False),
            )
        )
    ).scalar_one_or_none()
    if course is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Gmail subject not found")

    for model in (
        Assignment,
        CourseMaterial,
        Announcement,
        Notification,
        GmailProcessedMessage,
    ):
        await session.execute(
            delete(model).where(
                model.user_id == user.id,
                model.course_id == course.id,
            )
        )
    await session.commit()

    gmail_client = getattr(request.app.state, "gmail_client", None)
    run_async_bg = getattr(request.app.state, "run_post_login_sync", True)
    if run_async_bg:
        factory = getattr(request.app.state, "session_factory", None) or async_session_factory
        asyncio.create_task(
            _background_gmail_sync(
                factory,
                settings,
                user.id,
                {course.id},
                gmail_client=gmail_client,
            )
        )
        return {"status": "rescan_started", "course_id": course.id}

    try:
        stats = await sync_user_gmail(
            session,
            settings,
            user,
            gmail_client=gmail_client,
            dispatch_push=False,
            target_course_ids={course.id},
        )
    except httpx.HTTPStatusError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Gmail returned HTTP {exc.response.status_code}. Please try again.",
        ) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc)) from exc

    return {"status": "completed", "course_id": course.id, "stats": stats}
