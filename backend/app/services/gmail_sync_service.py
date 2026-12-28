from __future__ import annotations

import asyncio
import logging
from collections import defaultdict
from dataclasses import dataclass
from datetime import timedelta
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
    GmailProcessedMessage,
    Notification,
    OAuthToken,
    User,
    UserPreference,
)
from app.services.event_bus import event_bus
from app.services.gemini_extractor import (
    ExtractedEmailItem,
    extract_email_item as _default_extract_email_item,
    extract_email_item,
    extract_email_items_batch,
)
from app.services.gmail_client import (
    GmailClient,
    ParsedEmail,
    fetch_parsed_messages,
    get_gmail_client,
)
from app.services.google_auth import get_valid_access_token, has_gmail_scope
from app.services.push_service import send_push_to_user
from app.services.reminder_service import (
    check_reminders_for_user,
    is_course_in_active_semester,
    serialize_notification,
)

logger = logging.getLogger(__name__)

_gmail_sync_locks: dict[int, asyncio.Lock] = defaultdict(asyncio.Lock)


@dataclass
class _CourseSyncSpec:
    course_id: int
    name: str
    faculty_email: str
    subject_keywords: str | None
    existing_msg_ids: set[str]
    is_first_subject_sync: bool


@dataclass
class _PreparedEmailOutcome:
    course_id: int
    email: ParsedEmail
    classification: str
    extracted: ExtractedEmailItem | None
    is_first_subject_sync: bool


async def sync_user_gmail(
    session: AsyncSession,
    settings: Settings,
    user: User,
    gmail_client: GmailClient | None = None,
    *,
    dispatch_push: bool = True,
    target_course_ids: set[int] | None = None,
) -> dict[str, Any]:
    """Poll faculty emails for Gmail-backed courses and extract items via Gemini.

    Separates network/AI I/O from SQLite writes so concurrent requests never hit
    'database is locked' while Gemini or Gmail APIs are executing.
    """
    user_id = user.id
    lock = _gmail_sync_locks[user_id]
    async with lock:
        # Phase 1a: Read current configuration & processed message IDs with zero pending writes
        token_row = (
            await session.execute(select(OAuthToken).where(OAuthToken.user_id == user_id))
        ).scalar_one_or_none()
        if not has_gmail_scope(token_row, settings):
            await session.rollback()
            return {
                "skipped": True,
                "reason": "gmail_scope_missing",
                "gmail_subjects": 0,
                "new_assignments": 0,
                "new_announcements": 0,
                "new_materials": 0,
                "reminders_sent": 0,
            }

        course_stmt = select(Course).where(
            Course.user_id == user_id,
            Course.source == "gmail",
            Course.is_removed.is_(False),
        )
        if target_course_ids:
            course_stmt = course_stmt.where(Course.id.in_(target_course_ids))

        gmail_courses = list((await session.execute(course_stmt)).scalars().all())
        if not gmail_courses:
            await session.rollback()
            return {
                "skipped": True,
                "reason": "no_gmail_subjects",
                "gmail_subjects": 0,
                "new_assignments": 0,
                "new_announcements": 0,
                "new_materials": 0,
                "reminders_sent": 0,
            }

        specs: list[_CourseSyncSpec] = []
        for course in gmail_courses:
            existing_ids = set(
                (
                    await session.execute(
                        select(GmailProcessedMessage.gmail_message_id).where(
                            GmailProcessedMessage.user_id == user_id,
                            GmailProcessedMessage.course_id == course.id,
                        )
                    )
                )
                .scalars()
                .all()
            )
            specs.append(
                _CourseSyncSpec(
                    course_id=course.id,
                    name=course.name,
                    faculty_email=course.faculty_email or "",
                    subject_keywords=course.subject_keywords,
                    existing_msg_ids=existing_ids,
                    is_first_subject_sync=(len(existing_ids) == 0),
                )
            )

        access_token = await get_valid_access_token(session, settings, user_id)
        # Release any SQLite read snapshot cleanly before slow Gmail & Gemini calls
        await session.rollback()

        # Phase 1b: Fetch Gmail messages and run batched Gemini extractions in memory
        client = gmail_client or get_gmail_client(settings)
        outcomes: list[_PreparedEmailOutcome] = []
        used_gemini_batch = False

        for spec in specs:
            addrs = [
                addr.strip().lower()
                for addr in spec.faculty_email.split(",")
                if addr.strip()
            ]
            if not addrs:
                continue

            from_expr = " OR ".join(f"from:{addr}" for addr in addrs)
            query = f"({from_expr}) -from:classroom.google.com newer_than:180d"
            parsed_emails = await fetch_parsed_messages(
                client, access_token, query=query, max_results=100
            )
            if not parsed_emails:
                continue

            keywords = [
                kw.strip().lower()
                for kw in (spec.subject_keywords or "").split(",")
                if kw.strip()
            ]
            seen_in_batch: set[str] = set(spec.existing_msg_ids)
            to_extract: list[ParsedEmail] = []

            for email in parsed_emails:
                if email.message_id in seen_in_batch:
                    continue
                seen_in_batch.add(email.message_id)

                matches_kw = True
                if keywords:
                    haystack = f"{email.subject}\n{email.body_text}".lower()
                    matches_kw = any(kw in haystack for kw in keywords)

                if not matches_kw:
                    outcomes.append(
                        _PreparedEmailOutcome(
                            course_id=spec.course_id,
                            email=email,
                            classification="ignored_keyword",
                            extracted=None,
                            is_first_subject_sync=spec.is_first_subject_sync,
                        )
                    )
                else:
                    to_extract.append(email)

            if not to_extract:
                continue

            if extract_email_item is not _default_extract_email_item:
                extract_sem = asyncio.Semaphore(4)

                async def _process_patched(email: ParsedEmail) -> _PreparedEmailOutcome:
                    async with extract_sem:
                        extracted = await extract_email_item(email, spec.name, settings)
                        return _PreparedEmailOutcome(
                            course_id=spec.course_id,
                            email=email,
                            classification=extracted.kind,
                            extracted=extracted,
                            is_first_subject_sync=spec.is_first_subject_sync,
                        )

                outcomes.extend(
                    await asyncio.gather(*(_process_patched(e) for e in to_extract))
                )
            else:
                if used_gemini_batch and settings.gemini_adapter == "real" and settings.gemini_api_key:
                    await asyncio.sleep(1.5)
                extracted_map = await extract_email_items_batch(
                    to_extract, spec.name, settings
                )
                used_gemini_batch = True
                for email in to_extract:
                    extracted = extracted_map[email.message_id]
                    outcomes.append(
                        _PreparedEmailOutcome(
                            course_id=spec.course_id,
                            email=email,
                            classification=extracted.kind,
                            extracted=extracted,
                            is_first_subject_sync=spec.is_first_subject_sync,
                        )
                    )

        if not outcomes:
            return {
                "skipped": False,
                "gmail_subjects": len(specs),
                "new_assignments": 0,
                "new_announcements": 0,
                "new_materials": 0,
                "reminders_sent": 0,
            }

        # Phase 2: Fast DB write transaction
        pref = (
            await session.execute(
                select(UserPreference).where(UserPreference.user_id == user_id)
            )
        ).scalar_one_or_none()
        if pref is None:
            pref = UserPreference(
                user_id=user_id,
                sync_interval_minutes=settings.poll_interval_classroom_min,
            )
            session.add(pref)
            await session.flush()

        courses_by_id = {
            c.id: c
            for c in (
                await session.execute(
                    select(Course).where(
                        Course.user_id == user_id,
                        Course.source == "gmail",
                        Course.is_removed.is_(False),
                    )
                )
            )
            .scalars()
            .all()
        }
        existing_assign_ids = set(
            (
                await session.execute(
                    select(Assignment.google_coursework_id).where(Assignment.user_id == user_id)
                )
            )
            .scalars()
            .all()
        )
        existing_mat_ids = set(
            (
                await session.execute(
                    select(CourseMaterial.google_material_id).where(
                        CourseMaterial.user_id == user_id
                    )
                )
            )
            .scalars()
            .all()
        )
        existing_ann_ids = set(
            (
                await session.execute(
                    select(Announcement.google_announcement_id).where(
                        Announcement.user_id == user_id
                    )
                )
            )
            .scalars()
            .all()
        )
        existing_processed_pairs = set(
            (
                await session.execute(
                    select(
                        GmailProcessedMessage.course_id,
                        GmailProcessedMessage.gmail_message_id,
                    ).where(GmailProcessedMessage.user_id == user_id)
                )
            ).all()
        )

        now_ts = utcnow()
        new_assignments = 0
        new_announcements = 0
        new_materials = 0
        pending_notifications: list[tuple[Notification, bool]] = []

        for outcome in outcomes:
            course = courses_by_id.get(outcome.course_id)
            if course is None:
                continue
            email = outcome.email
            if (course.id, email.message_id) in existing_processed_pairs:
                continue

            extracted = outcome.extracted
            if extracted is not None:
                should_notify = (
                    not course.is_muted
                    and is_course_in_active_semester(course, pref)
                    and not (
                        outcome.is_first_subject_sync
                        and email.received_at < now_ts - timedelta(hours=48)
                    )
                )
                g_entity_id = f"gmail:{course.id}:{email.message_id}"

                if extracted.kind == "assignment" and g_entity_id not in existing_assign_ids:
                    existing_assign_ids.add(g_entity_id)
                    assignment = Assignment(
                        user_id=user_id,
                        course_id=course.id,
                        google_coursework_id=g_entity_id,
                        source="gmail",
                        title=extracted.title,
                        description=extracted.summary,
                        work_type="ASSIGNMENT",
                        alternate_link=email.gmail_url,
                        due_at=extracted.due_at,
                        has_due_time=extracted.has_due_time,
                        submission_state="CREATED",
                        attachments_json=email.attachments,
                        google_creation_time=email.received_at,
                        google_update_time=email.received_at,
                    )
                    session.add(assignment)
                    await session.flush()
                    new_assignments += 1

                    if should_notify and pref.notify_new_assignments:
                        due_note = (
                            f"Due {extracted.due_at.strftime('%b %d at %H:%M UTC')}"
                            if extracted.due_at and extracted.has_due_time
                            else f"Due {extracted.due_at.strftime('%b %d')}"
                            if extracted.due_at
                            else "No deadline detected (edit anytime)"
                        )
                        notif = Notification(
                            user_id=user_id,
                            course_id=course.id,
                            kind="new_assignment",
                            title=f"Faculty email assignment: {assignment.title}",
                            body=f"{course.name}: {due_note}",
                            target_url=email.gmail_url,
                            entity_type="assignment",
                            entity_id=assignment.id,
                            dedupe_key=f"gmail_cw:{assignment.id}",
                        )
                        session.add(notif)
                        pending_notifications.append((notif, True))

                elif extracted.kind == "material" and g_entity_id not in existing_mat_ids:
                    existing_mat_ids.add(g_entity_id)
                    mat = CourseMaterial(
                        user_id=user_id,
                        course_id=course.id,
                        google_material_id=g_entity_id,
                        title=extracted.title,
                        description=extracted.summary,
                        alternate_link=email.gmail_url,
                        attachments_json=email.attachments,
                        google_creation_time=email.received_at,
                        google_update_time=email.received_at,
                    )
                    session.add(mat)
                    await session.flush()
                    new_materials += 1

                    if should_notify and pref.notify_materials:
                        notif = Notification(
                            user_id=user_id,
                            course_id=course.id,
                            kind="new_material",
                            title=f"Faculty email material: {mat.title}",
                            body=f"Sent by {email.sender_name} in {course.name}",
                            target_url=email.gmail_url,
                            entity_type="material",
                            entity_id=mat.id,
                            dedupe_key=f"gmail_mat:{mat.id}",
                        )
                        session.add(notif)
                        pending_notifications.append((notif, True))

                elif extracted.kind == "announcement" and g_entity_id not in existing_ann_ids:
                    existing_ann_ids.add(g_entity_id)
                    ann_body = (
                        f"{extracted.title}\n\n{extracted.summary}"
                        if extracted.summary and extracted.summary != extracted.title
                        else (extracted.summary or extracted.title)
                    )
                    ann = Announcement(
                        user_id=user_id,
                        course_id=course.id,
                        google_announcement_id=g_entity_id,
                        text=ann_body,
                        alternate_link=email.gmail_url,
                        attachments_json=email.attachments,
                        google_creation_time=email.received_at,
                        google_update_time=email.received_at,
                    )
                    session.add(ann)
                    await session.flush()
                    new_announcements += 1

                    if should_notify and pref.notify_announcements:
                        notif = Notification(
                            user_id=user_id,
                            course_id=course.id,
                            kind="new_announcement",
                            title=f"Faculty email in {course.name}",
                            body=extracted.title,
                            target_url=email.gmail_url,
                            entity_type="announcement",
                            entity_id=ann.id,
                            dedupe_key=f"gmail_ann:{ann.id}",
                        )
                        session.add(notif)
                        pending_notifications.append((notif, True))

            session.add(
                GmailProcessedMessage(
                    user_id=user_id,
                    course_id=course.id,
                    gmail_message_id=email.message_id,
                    sender_email=email.sender_email,
                    subject=email.subject[:512],
                    classification=outcome.classification,
                )
            )
            existing_processed_pairs.add((course.id, email.message_id))

        await session.commit()

        for notif, should_push in pending_notifications:
            await session.refresh(notif)
            event_bus.publish(user_id, "notification", serialize_notification(notif))
            if should_push and dispatch_push:
                await send_push_to_user(
                    session,
                    settings,
                    user_id,
                    {
                        "title": notif.title,
                        "body": notif.body,
                        "url": notif.target_url or "/",
                        "tag": notif.dedupe_key or f"notif-{notif.id}",
                        "kind": notif.kind,
                    },
                )

        user_row = await session.get(User, user_id)
        reminders_sent = 0
        if user_row is not None:
            reminders_sent = await check_reminders_for_user(
                session, settings, user_row, dispatch_push=dispatch_push
            )

        stats = {
            "skipped": False,
            "gmail_subjects": len(specs),
            "new_assignments": new_assignments,
            "new_announcements": new_announcements,
            "new_materials": new_materials,
            "reminders_sent": reminders_sent,
        }
        if new_assignments or new_announcements or new_materials or reminders_sent:
            last_sync = (
                ensure_utc(user_row.last_synced_at).isoformat()
                if user_row and user_row.last_synced_at
                else now_ts.isoformat()
            )
            event_bus.publish(
                user_id,
                "sync_completed",
                {**stats, "last_synced_at": last_sync},
            )
        return stats
