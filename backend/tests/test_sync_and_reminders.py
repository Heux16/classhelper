from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from cryptography.fernet import Fernet
from sqlalchemy import select

from app.config import Settings
from app.database import create_engine_and_sessionmaker, init_db
from app.models import Assignment, Course, Notification, OAuthToken, User, UserPreference
from app.security import TokenCipher
from app.services.reminder_service import check_reminders_for_user
from app.services.sync_service import sync_user_classroom


class FakeClassroomClient:
    def __init__(self) -> None:
        self.courses: list[dict[str, Any]] = []
        self.coursework: dict[str, list[dict[str, Any]]] = {}
        self.submissions: dict[str, list[dict[str, Any]]] = {}
        self.announcements: dict[str, list[dict[str, Any]]] = {}
        self.materials: dict[str, list[dict[str, Any]]] = {}

    async def list_courses(self, access_token: str) -> list[dict[str, Any]]:
        return self.courses

    async def list_coursework(self, access_token: str, course_id: str) -> list[dict[str, Any]]:
        return self.coursework.get(course_id, [])

    async def list_my_submissions(self, access_token: str, course_id: str) -> list[dict[str, Any]]:
        return self.submissions.get(course_id, [])

    async def list_announcements(self, access_token: str, course_id: str) -> list[dict[str, Any]]:
        return self.announcements.get(course_id, [])

    async def list_materials(self, access_token: str, course_id: str) -> list[dict[str, Any]]:
        return self.materials.get(course_id, [])


def _make_settings(db_path: Path) -> Settings:
    return Settings(
        app_env="test",
        app_base_url="http://localhost:5173",
        api_base_url="http://localhost:8000",
        cors_origins=["http://localhost:5173"],
        database_url=f"sqlite+aiosqlite:///{db_path.as_posix()}",
        google_oauth_client_id="client-id",
        google_oauth_client_secret="client-secret",
        google_oauth_redirect_uri="http://localhost:8000/api/v1/auth/callback",
        allowed_email_suffix=".edu.in",
        google_adapter="real",
        session_secret="test-secret",
        session_ttl_hours=24,
        cookie_secure=False,
        oauth_token_encryption_keys=f"k1:{Fernet.generate_key().decode()}",
        poll_interval_classroom_min=15,
        vapid_public_key="",
        vapid_private_key="",
        vapid_subject="mailto:test@campus.edu.in",
    )


async def _seed_user(session_factory, settings: Settings) -> int:
    cipher = TokenCipher(settings.oauth_token_encryption_keys)
    async with session_factory() as session:
        user = User(
            google_sub="sub-1",
            email="student@campus.edu.in",
            name="Test Student",
        )
        session.add(user)
        await session.flush()
        session.add(
            OAuthToken(
                user_id=user.id,
                access_token_enc=cipher.encrypt("valid-access"),
                refresh_token_enc=cipher.encrypt("valid-refresh"),
                expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
                scope="classroom",
            )
        )
        session.add(
            UserPreference(
                user_id=user.id,
                reminder_hours_json=[24, 2],
                sync_interval_minutes=15,
            )
        )
        await session.commit()
        return user.id


async def test_initial_and_incremental_sync_and_push_dispatch(
    tmp_path: Path, monkeypatch
) -> None:
    db_path = tmp_path / "sync.db"
    settings = _make_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)
    user_id = await _seed_user(session_factory, settings)

    pushed_payloads: list[dict[str, Any]] = []

    async def fake_send_push(session, cfg, uid, payload):
        pushed_payloads.append(payload)
        return (1, 0)

    monkeypatch.setattr("app.services.sync_service.send_push_to_user", fake_send_push)
    monkeypatch.setattr("app.services.reminder_service.send_push_to_user", fake_send_push)

    future_due = datetime.now(timezone.utc) + timedelta(days=5)
    client = FakeClassroomClient()
    client.courses = [{"id": "c1", "name": "Algorithms", "courseState": "ACTIVE"}]
    client.coursework["c1"] = [
        {
            "id": "cw1",
            "title": "HW 1",
            "dueDate": {
                "year": future_due.year,
                "month": future_due.month,
                "day": future_due.day,
            },
            "dueTime": {"hours": future_due.hour, "minutes": future_due.minute},
        }
    ]
    client.submissions["c1"] = [{"courseWorkId": "cw1", "state": "CREATED"}]
    client.announcements["c1"] = [{"id": "a1", "text": "Welcome to Algorithms"}]
    client.materials["c1"] = [{"id": "m1", "title": "Syllabus PDF"}]

    # Initial sync: populates DB, creates 1 summary notification, sends 0 push alerts
    async with session_factory() as session:
        user = await session.get(User, user_id)
        assert user is not None
        stats1 = await sync_user_classroom(session, settings, user, client=client)
        assert stats1["courses"] == 1
        assert stats1["new_assignments"] == 1
        assert len(pushed_payloads) == 0

        notifs1 = (
            (await session.execute(select(Notification).where(Notification.user_id == user_id)))
            .scalars()
            .all()
        )
        assert len(notifs1) == 1
        assert notifs1[0].kind == "sync_summary"

    # Incremental sync: add new assignment, change HW 1 due date, add announcement & material
    extended_due = future_due + timedelta(days=2)
    new_due = datetime.now(timezone.utc) + timedelta(days=3)
    client.coursework["c1"] = [
        {
            "id": "cw1",
            "title": "HW 1",
            "dueDate": {
                "year": extended_due.year,
                "month": extended_due.month,
                "day": extended_due.day,
            },
            "dueTime": {"hours": extended_due.hour, "minutes": extended_due.minute},
        },
        {
            "id": "cw2",
            "title": "HW 2: Dynamic Programming",
            "dueDate": {
                "year": new_due.year,
                "month": new_due.month,
                "day": new_due.day,
            },
            "dueTime": {"hours": new_due.hour, "minutes": new_due.minute},
        },
    ]
    client.announcements["c1"].append({"id": "a2", "text": "Midterm next Friday"})
    client.materials["c1"].append({"id": "m2", "title": "DP Lecture Notes"})

    async with session_factory() as session:
        user = await session.get(User, user_id)
        assert user is not None
        stats2 = await sync_user_classroom(session, settings, user, client=client)
        assert stats2["new_assignments"] == 1
        assert stats2["deadline_changes"] == 1
        assert stats2["new_announcements"] == 1
        assert stats2["new_materials"] == 1
        assert len(pushed_payloads) == 4

        notifs2 = (
            (
                await session.execute(
                    select(Notification)
                    .where(Notification.user_id == user_id)
                    .order_by(Notification.id.asc())
                )
            )
            .scalars()
            .all()
        )
        kinds = [n.kind for n in notifs2]
        assert kinds == [
            "sync_summary",
            "deadline_changed",
            "new_assignment",
            "new_announcement",
            "new_material",
        ]

    await engine.dispose()


async def test_reminder_deduplication_turned_in_and_muted_courses(
    tmp_path: Path, monkeypatch
) -> None:
    db_path = tmp_path / "reminders.db"
    settings = _make_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)
    user_id = await _seed_user(session_factory, settings)

    push_calls: list[dict[str, Any]] = []

    async def fake_send_push(session, cfg, uid, payload):
        push_calls.append(payload)
        return (1, 0)

    monkeypatch.setattr("app.services.reminder_service.send_push_to_user", fake_send_push)

    base_now = datetime(2026, 12, 28, 12, 0, tzinfo=timezone.utc)
    due_target = base_now + timedelta(hours=20)

    async with session_factory() as session:
        c_active = Course(user_id=user_id, google_course_id="c1", name="OS", is_muted=False)
        c_muted = Course(user_id=user_id, google_course_id="c2", name="Art", is_muted=True)
        session.add_all([c_active, c_muted])
        await session.flush()

        a_pending = Assignment(
            user_id=user_id,
            course_id=c_active.id,
            google_coursework_id="cw-pending",
            title="Kernel Threads Lab",
            due_at=due_target,
            has_due_time=True,
            submission_state="CREATED",
        )
        a_turned_in = Assignment(
            user_id=user_id,
            course_id=c_active.id,
            google_coursework_id="cw-done",
            title="Shell Lab",
            due_at=due_target,
            has_due_time=True,
            submission_state="TURNED_IN",
        )
        a_muted = Assignment(
            user_id=user_id,
            course_id=c_muted.id,
            google_coursework_id="cw-muted",
            title="Sketchbook",
            due_at=due_target,
            has_due_time=True,
            submission_state="CREATED",
        )
        session.add_all([a_pending, a_turned_in, a_muted])
        await session.commit()

        user = await session.get(User, user_id)
        assert user is not None

        # At T - 20h: only a_pending gets a 24h reminder
        sent1 = await check_reminders_for_user(session, settings, user, now=base_now)
        assert sent1 == 1
        assert len(push_calls) == 1

        # Re-running at T - 19h must deduplicate
        sent2 = await check_reminders_for_user(
            session, settings, user, now=base_now + timedelta(hours=1)
        )
        assert sent2 == 0

        # At T - 1.5h: 2h reminder fires
        sent3 = await check_reminders_for_user(
            session, settings, user, now=due_target - timedelta(minutes=90)
        )
        assert sent3 == 1
        assert len(push_calls) == 2

    await engine.dispose()
