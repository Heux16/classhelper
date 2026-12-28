from __future__ import annotations

import asyncio
import logging
import zlib
from collections import defaultdict
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.database import ensure_utc, utcnow
from app.models import (
    Announcement,
    Assignment,
    Course,
    CourseMaterial,
    Notification,
    User,
    UserPreference,
)
from app.services.classroom_client import (
    ClassroomClient,
    get_classroom_client,
    normalize_attachments,
    parse_classroom_due_at,
    parse_google_timestamp,
)
from app.services.event_bus import event_bus
from app.services.google_auth import get_valid_access_token
from app.services.push_service import send_push_to_user
from app.services.reminder_service import (
    check_reminders_for_user,
    is_course_in_active_semester,
    serialize_notification,
)

logger = logging.getLogger(__name__)

_user_sync_locks: dict[int, asyncio.Lock] = defaultdict(asyncio.Lock)


def _course_color_index(google_course_id: str) -> int:
    return zlib.crc32(google_course_id.encode("utf-8")) % 6


def _format_due_summary(due_at: datetime | None, has_due_time: bool) -> str:
    if due_at is None:
        return "no due date"
    if has_due_time:
        return due_at.strftime("%b %d at %H:%M UTC")
    return due_at.strftime("%b %d")


def _truncate_text(text: str, max_len: int = 160) -> str:
    collapsed = " ".join(text.split())
    if len(collapsed) <= max_len:
        return collapsed
    return collapsed[: max_len - 1].rstrip() + "…"


async def sync_user_classroom(
    session: AsyncSession,
    settings: Settings,
    user: User,
    client: ClassroomClient | None = None,
    *,
    dispatch_push: bool = True,
    suppress_notifications_for_course_ids: set[int] | None = None,
) -> dict[str, Any]:
    """Synchronize courses, assignments, submissions, announcements, and materials."""
    lock = _user_sync_locks[user.id]
    async with lock:
        pref_stmt = select(UserPreference).where(UserPreference.user_id == user.id)
        pref = (await session.execute(pref_stmt)).scalar_one_or_none()
        if pref is None:
            pref = UserPreference(
                user_id=user.id,
                sync_interval_minutes=settings.poll_interval_classroom_min,
            )
            session.add(pref)
            await session.flush()

        classroom = client or get_classroom_client(settings)
        is_initial = not user.initial_sync_completed

        try:
            access_token = await get_valid_access_token(session, settings, user.id)
            raw_courses = await classroom.list_courses(access_token)

            existing_courses = {
                c.google_course_id: c
                for c in (
                    await session.execute(select(Course).where(Course.user_id == user.id))
                )
                .scalars()
                .all()
            }
            existing_assignments = {
                a.google_coursework_id: a
                for a in (
                    await session.execute(select(Assignment).where(Assignment.user_id == user.id))
                )
                .scalars()
                .all()
            }
            existing_announcements = {
                ann.google_announcement_id: ann
                for ann in (
                    await session.execute(
                        select(Announcement).where(Announcement.user_id == user.id)
                    )
                )
                .scalars()
                .all()
            }
            existing_materials = {
                mat.google_material_id: mat
                for mat in (
                    await session.execute(
                        select(CourseMaterial).where(CourseMaterial.user_id == user.id)
                    )
                )
                .scalars()
                .all()
            }

            new_assignments_count = 0
            deadline_changes_count = 0
            new_announcements_count = 0
            new_materials_count = 0
            total_assignments_seen = 0
            active_courses_synced = 0
            pending_notifications: list[tuple[Notification, bool]] = []

            for raw_course in raw_courses:
                g_course_id = str(raw_course["id"])
                course = existing_courses.get(g_course_id)
                if course is not None and course.is_removed:
                    continue

                if course is None:
                    course = Course(
                        user_id=user.id,
                        google_course_id=g_course_id,
                        name=raw_course.get("name") or "Untitled Course",
                        section=raw_course.get("section"),
                        description_heading=raw_course.get("descriptionHeading"),
                        room=raw_course.get("room"),
                        alternate_link=raw_course.get("alternateLink"),
                        course_state=raw_course.get("courseState") or "ACTIVE",
                        color_index=_course_color_index(g_course_id),
                    )
                    session.add(course)
                    await session.flush()
                    existing_courses[g_course_id] = course
                else:
                    course.name = raw_course.get("name") or course.name
                    course.section = raw_course.get("section")
                    course.description_heading = raw_course.get("descriptionHeading")
                    course.room = raw_course.get("room")
                    course.alternate_link = raw_course.get("alternateLink")
                    course.course_state = raw_course.get("courseState") or "ACTIVE"

                active_courses_synced += 1
                suppress_course = is_initial or (
                    course.id in (suppress_notifications_for_course_ids or ())
                )

                raw_cw, raw_subs, raw_anns, raw_mats = await asyncio.gather(
                    classroom.list_coursework(access_token, g_course_id),
                    classroom.list_my_submissions(access_token, g_course_id),
                    classroom.list_announcements(access_token, g_course_id),
                    classroom.list_materials(access_token, g_course_id),
                )

                sub_by_cw = {
                    str(sub["courseWorkId"]): sub
                    for sub in raw_subs
                    if sub.get("courseWorkId")
                }

                for cw in raw_cw:
                    total_assignments_seen += 1
                    g_cw_id = str(cw["id"])
                    due_at, has_due_time = parse_classroom_due_at(
                        cw.get("dueDate"), cw.get("dueTime")
                    )
                    sub = sub_by_cw.get(g_cw_id, {})
                    submission_state = str(sub.get("state") or "CREATED")
                    is_late = bool(sub.get("late", False))
                    assigned_grade = sub.get("assignedGrade")
                    attachments = normalize_attachments(cw.get("materials"))
                    created_ts = parse_google_timestamp(cw.get("creationTime"))
                    updated_ts = parse_google_timestamp(cw.get("updateTime"))

                    assignment = existing_assignments.get(g_cw_id)
                    if assignment is None:
                        assignment = Assignment(
                            user_id=user.id,
                            course_id=course.id,
                            google_coursework_id=g_cw_id,
                            title=cw.get("title") or "Untitled Assignment",
                            description=cw.get("description"),
                            work_type=cw.get("workType") or "ASSIGNMENT",
                            alternate_link=cw.get("alternateLink"),
                            max_points=cw.get("maxPoints"),
                            due_at=due_at,
                            has_due_time=has_due_time,
                            submission_state=submission_state,
                            late=is_late,
                            assigned_grade=assigned_grade,
                            attachments_json=attachments,
                            google_creation_time=created_ts,
                            google_update_time=updated_ts,
                        )
                        session.add(assignment)
                        await session.flush()
                        existing_assignments[g_cw_id] = assignment
                        new_assignments_count += 1

                        if (
                            not suppress_course
                            and not course.is_muted
                            and is_course_in_active_semester(course, pref)
                            and pref.notify_new_assignments
                        ):
                            due_label = _format_due_summary(due_at, has_due_time)
                            notif = Notification(
                                user_id=user.id,
                                course_id=course.id,
                                kind="new_assignment",
                                title=f"New assignment: {assignment.title}",
                                body=f"{course.name}: Due {due_label}"
                                if due_at
                                else f"{course.name}: No due date",
                                target_url=assignment.alternate_link or course.alternate_link,
                                entity_type="assignment",
                                entity_id=assignment.id,
                                dedupe_key=f"new_cw:{assignment.id}",
                            )
                            session.add(notif)
                            pending_notifications.append((notif, True))
                    else:
                        old_due = ensure_utc(assignment.due_at)
                        old_has_time = assignment.has_due_time

                        assignment.course_id = course.id
                        assignment.title = cw.get("title") or assignment.title
                        assignment.description = cw.get("description")
                        assignment.work_type = cw.get("workType") or assignment.work_type
                        assignment.alternate_link = cw.get("alternateLink")
                        assignment.max_points = cw.get("maxPoints")
                        if not assignment.user_edited_due:
                            assignment.due_at = due_at
                            assignment.has_due_time = has_due_time
                        assignment.submission_state = submission_state
                        assignment.late = is_late
                        assignment.assigned_grade = assigned_grade
                        assignment.attachments_json = attachments
                        assignment.google_creation_time = created_ts
                        assignment.google_update_time = updated_ts

                        if not assignment.user_edited_due and old_due != due_at:
                            deadline_changes_count += 1
                            if (
                                not suppress_course
                                and not course.is_muted
                                and is_course_in_active_semester(course, pref)
                                and pref.notify_deadline_changes
                            ):
                                old_label = _format_due_summary(old_due, old_has_time)
                                new_label = _format_due_summary(due_at, has_due_time)
                                due_token = due_at.isoformat() if due_at else "none"
                                notif = Notification(
                                    user_id=user.id,
                                    course_id=course.id,
                                    kind="deadline_changed",
                                    title=f"Deadline updated: {assignment.title}",
                                    body=f"{course.name} moved due date from {old_label} to {new_label}",
                                    target_url=assignment.alternate_link or course.alternate_link,
                                    entity_type="assignment",
                                    entity_id=assignment.id,
                                    dedupe_key=f"due_chg:{assignment.id}:{due_token}",
                                )
                                session.add(notif)
                                pending_notifications.append((notif, True))

                for ann in raw_anns:
                    g_ann_id = str(ann["id"])
                    if g_ann_id in existing_announcements:
                        existing_ann = existing_announcements[g_ann_id]
                        existing_ann.text = ann.get("text") or existing_ann.text
                        existing_ann.alternate_link = ann.get("alternateLink")
                        existing_ann.attachments_json = normalize_attachments(
                            ann.get("materials")
                        )
                        existing_ann.google_update_time = parse_google_timestamp(
                            ann.get("updateTime")
                        )
                        continue

                    ann_text = (ann.get("text") or "").strip() or "(Attachment posted)"
                    ann_row = Announcement(
                        user_id=user.id,
                        course_id=course.id,
                        google_announcement_id=g_ann_id,
                        text=ann_text,
                        alternate_link=ann.get("alternateLink"),
                        attachments_json=normalize_attachments(ann.get("materials")),
                        google_creation_time=parse_google_timestamp(ann.get("creationTime")),
                        google_update_time=parse_google_timestamp(ann.get("updateTime")),
                    )
                    session.add(ann_row)
                    await session.flush()
                    existing_announcements[g_ann_id] = ann_row
                    new_announcements_count += 1

                    if (
                        not suppress_course
                        and not course.is_muted
                        and is_course_in_active_semester(course, pref)
                        and pref.notify_announcements
                    ):
                        notif = Notification(
                            user_id=user.id,
                            course_id=course.id,
                            kind="new_announcement",
                            title=f"Announcement in {course.name}",
                            body=_truncate_text(ann_text),
                            target_url=ann_row.alternate_link or course.alternate_link,
                            entity_type="announcement",
                            entity_id=ann_row.id,
                            dedupe_key=f"new_ann:{ann_row.id}",
                        )
                        session.add(notif)
                        pending_notifications.append((notif, True))

                for mat in raw_mats:
                    g_mat_id = str(mat["id"])
                    if g_mat_id in existing_materials:
                        existing_mat = existing_materials[g_mat_id]
                        existing_mat.title = mat.get("title") or existing_mat.title
                        existing_mat.description = mat.get("description")
                        existing_mat.alternate_link = mat.get("alternateLink")
                        existing_mat.attachments_json = normalize_attachments(
                            mat.get("materials")
                        )
                        existing_mat.google_update_time = parse_google_timestamp(
                            mat.get("updateTime")
                        )
                        continue

                    mat_row = CourseMaterial(
                        user_id=user.id,
                        course_id=course.id,
                        google_material_id=g_mat_id,
                        title=mat.get("title") or "Course Material",
                        description=mat.get("description"),
                        alternate_link=mat.get("alternateLink"),
                        attachments_json=normalize_attachments(mat.get("materials")),
                        google_creation_time=parse_google_timestamp(mat.get("creationTime")),
                        google_update_time=parse_google_timestamp(mat.get("updateTime")),
                    )
                    session.add(mat_row)
                    await session.flush()
                    existing_materials[g_mat_id] = mat_row
                    new_materials_count += 1

                    if (
                        not suppress_course
                        and not course.is_muted
                        and is_course_in_active_semester(course, pref)
                        and pref.notify_materials
                    ):
                        notif = Notification(
                            user_id=user.id,
                            course_id=course.id,
                            kind="new_material",
                            title=f"New material: {mat_row.title}",
                            body=f"Posted in {course.name}",
                            target_url=mat_row.alternate_link or course.alternate_link,
                            entity_type="material",
                            entity_id=mat_row.id,
                            dedupe_key=f"new_mat:{mat_row.id}",
                        )
                        session.add(notif)
                        pending_notifications.append((notif, True))

            if is_initial:
                summary_notif = Notification(
                    user_id=user.id,
                    course_id=None,
                    kind="sync_summary",
                    title="Connected Google Classroom",
                    body=(
                        f"Synced {active_courses_synced} active courses and "
                        f"{total_assignments_seen} assignments."
                    ),
                    target_url="/",
                    dedupe_key=f"initial_sync:{user.id}",
                )
                session.add(summary_notif)
                pending_notifications.append((summary_notif, False))
                user.initial_sync_completed = True

            now_ts = utcnow()
            user.last_synced_at = now_ts
            user.last_sync_error = None
            await session.commit()

            for notif, should_push in pending_notifications:
                await session.refresh(notif)
                event_bus.publish(user.id, "notification", serialize_notification(notif))
                if should_push and dispatch_push:
                    await send_push_to_user(
                        session,
                        settings,
                        user.id,
                        {
                            "title": notif.title,
                            "body": notif.body,
                            "url": notif.target_url or "/",
                            "tag": notif.dedupe_key or f"notif-{notif.id}",
                            "kind": notif.kind,
                        },
                    )

            reminders_sent = await check_reminders_for_user(
                session, settings, user, dispatch_push=dispatch_push
            )

            stats = {
                "courses": active_courses_synced,
                "new_assignments": new_assignments_count,
                "deadline_changes": deadline_changes_count,
                "new_announcements": new_announcements_count,
                "new_materials": new_materials_count,
                "reminders_sent": reminders_sent,
                "last_synced_at": now_ts.isoformat(),
            }
            event_bus.publish(user.id, "sync_completed", stats)
            return stats

        except Exception as exc:
            await session.rollback()
            err_msg = str(exc)[:500]
            user_row = await session.get(User, user.id)
            if user_row is not None:
                user_row.last_sync_error = err_msg
                await session.commit()
            event_bus.publish(user.id, "sync_error", {"error": err_msg})
            logger.exception("Classroom sync failed for user_id=%s", user.id)
            raise
