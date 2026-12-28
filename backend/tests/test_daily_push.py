from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx
from cryptography.fernet import Fernet
from sqlalchemy import select

from app.config import Settings
from app.database import create_engine_and_sessionmaker, init_db
from app.main import create_app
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
from app.services.classroom_client import MockClassroomClient
from app.services.daily_push_service import check_daily_push_for_user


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
        google_adapter="mock",
        session_secret="daily-push-test-secret",
        session_ttl_hours=24,
        cookie_secure=False,
        oauth_token_encryption_keys=f"k1:{Fernet.generate_key().decode()}",
        poll_interval_classroom_min=15,
        vapid_public_key="",
        vapid_private_key="",
        vapid_subject="mailto:test@campus.edu.in",
    )


async def test_morning_brief_and_attendance_nudge_logic_and_dedup(
    tmp_path: Path, monkeypatch
) -> None:
    db_path = tmp_path / "daily_push.db"
    settings = _make_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)

    pushed: list[dict[str, Any]] = []

    async def fake_send_push(_session, _settings, _user_id, payload, *, errors_out=None):
        pushed.append(payload)
        return 1, 0

    monkeypatch.setattr("app.services.daily_push_service.send_push_to_user", fake_send_push)

    async with session_factory() as session:
        user = User(google_sub="sub-daily", email="student@iiitnr.edu.in", name="Student")
        session.add(user)
        await session.flush()

        pref = UserPreference(
            user_id=user.id,
            current_semester="Sem 5",
            morning_brief_enabled=True,
            morning_brief_time="08:15",
            attendance_nudge_enabled=True,
            attendance_nudge_time="18:30",
            timezone_offset_minutes=330,  # IST +05:30
        )
        session.add(pref)

        c1 = Course(
            user_id=user.id,
            google_course_id="c-dccn",
            name="DCCN",
            semester="Sem 5",
            room="Room 204",
        )
        c2 = Course(
            user_id=user.id,
            google_course_id="c-old",
            name="Old Sem 4 Subject",
            semester="Sem 4",
        )
        session.add_all([c1, c2])
        await session.flush()

        # Monday slot for Sem 5 DCCN + Monday slot for Sem 4 (should be ignored)
        slot_dccn = TimetableSlot(
            user_id=user.id,
            course_id=c1.id,
            day_of_week=0,
            start_time="09:00",
            end_time="10:00",
            duration_hours=1,
            class_type="lecture",
            room="Room 204",
        )
        slot_old = TimetableSlot(
            user_id=user.id,
            course_id=c2.id,
            day_of_week=0,
            start_time="11:00",
            end_time="12:00",
            duration_hours=1,
            class_type="lecture",
        )
        session.add_all([slot_dccn, slot_old])

        # Assignment due Monday 2026-12-28 at 17:00 IST (11:30 UTC)
        session.add(
            Assignment(
                user_id=user.id,
                course_id=c1.id,
                google_coursework_id="a1",
                title="Routing Lab Report",
                due_at=datetime(2026, 12, 28, 11, 30, tzinfo=timezone.utc),
                has_due_time=True,
            )
        )
        # Put DCCN below 75% (1 present, 1 absent = 50%)
        session.add_all(
            [
                AttendanceRecord(
                    user_id=user.id,
                    course_id=c1.id,
                    class_date="2026-12-21",
                    session_key="slot:prev:1",
                    status="present",
                    duration_hours=1,
                ),
                AttendanceRecord(
                    user_id=user.id,
                    course_id=c1.id,
                    class_date="2026-12-22",
                    session_key="slot:prev:2",
                    status="absent",
                    duration_hours=1,
                ),
            ]
        )
        await session.commit()

        # 08:20 IST on Monday 2026-12-28 = 02:50 UTC -> Morning Brief fires!
        mon_morning_utc = datetime(2026, 12, 28, 2, 50, tzinfo=timezone.utc)
        sent = await check_daily_push_for_user(session, settings, user, now=mon_morning_utc)
        assert sent == 1
        assert len(pushed) == 1
        assert pushed[0]["kind"] == "morning_brief"
        assert "1 class" in pushed[0]["title"]
        assert "1 deadline" in pushed[0]["title"]
        assert "DCCN (Room 204)" in pushed[0]["body"]
        assert "Routing Lab Report" in pushed[0]["body"]
        assert "Old Sem 4" not in pushed[0]["body"]

        # Running again at 08:25 IST must NOT duplicate
        assert (
            await check_daily_push_for_user(
                session, settings, user, now=mon_morning_utc + timedelta(minutes=5)
            )
            == 0
        )

        # 18:35 IST on Monday 2026-12-28 = 13:05 UTC -> Attendance Nudge fires with <75% warning!
        mon_evening_utc = datetime(2026, 12, 28, 13, 5, tzinfo=timezone.utc)
        sent_eve = await check_daily_push_for_user(session, settings, user, now=mon_evening_utc)
        assert sent_eve == 1
        assert pushed[-1]["kind"] == "attendance_nudge"
        assert "Log attendance for 1 class" in pushed[-1]["title"]
        assert "DCCN" in pushed[-1]["body"]
        assert "below 75%" in pushed[-1]["body"]

        # Next Monday 2027-01-04 is marked as a Holiday -> morning brief AND evening nudge skip!
        session.add(
            AcademicHoliday(
                user_id=user.id,
                holiday_date="2027-01-04",
                name="Winter Holiday",
                source="manual",
            )
        )
        await session.commit()

        hol_morning_utc = datetime(2027, 1, 4, 2, 50, tzinfo=timezone.utc)
        hol_evening_utc = datetime(2027, 1, 4, 13, 5, tzinfo=timezone.utc)
        assert await check_daily_push_for_user(session, settings, user, now=hol_morning_utc) == 0
        assert await check_daily_push_for_user(session, settings, user, now=hol_evening_utc) == 0

        # Adding an Extra Class on that holiday makes morning brief fire cleanly
        session.add(
            ExtraClass(
                user_id=user.id,
                course_id=c1.id,
                class_date="2027-01-04",
                start_time="15:00",
                end_time="16:00",
                duration_hours=1,
                class_type="lab",
                room="CC Lab",
            )
        )
        await session.commit()
        assert await check_daily_push_for_user(session, settings, user, now=hol_morning_utc) == 1
        assert "Winter Holiday" in pushed[-1]["body"]
        assert "DCCN (CC Lab)" in pushed[-1]["body"]

        # If all classes on Tuesday 2027-01-11 (Monday) are already logged -> evening nudge skips
        session.add(
            AttendanceRecord(
                user_id=user.id,
                course_id=c1.id,
                class_date="2027-01-11",
                timetable_slot_id=slot_dccn.id,
                session_key=f"slot:{slot_dccn.id}:2027-01-11",
                status="present",
                duration_hours=1,
            )
        )
        await session.commit()
        logged_evening_utc = datetime(2027, 1, 11, 13, 5, tzinfo=timezone.utc)
        assert await check_daily_push_for_user(session, settings, user, now=logged_evening_utc) == 0

        notifs = (await session.execute(select(Notification))).scalars().all()
        assert len(notifs) == 3

    await engine.dispose()


async def test_daily_push_preferences_and_send_now_endpoint(tmp_path: Path) -> None:
    db_path = tmp_path / "daily_api.db"
    settings = _make_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)

    app = create_app(
        settings=settings,
        session_factory=session_factory,
        classroom_client=MockClassroomClient(),
        enable_background_loops=False,
        run_post_login_sync=False,
    )

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as http:
        login_res = await http.get("/api/v1/auth/google/login", follow_redirects=False)
        cb_url = login_res.headers["location"].replace("http://localhost:8000", "")
        await http.get(cb_url, follow_redirects=False)

        pref = (await http.get("/api/v1/preferences")).json()
        assert pref["morning_brief_enabled"] is True
        assert pref["morning_brief_time"] == "08:15"
        assert pref["attendance_nudge_enabled"] is True
        assert pref["attendance_nudge_time"] == "18:30"
        assert pref["timezone_offset_minutes"] == 330

        upd = await http.patch(
            "/api/v1/preferences",
            json={
                "morning_brief_time": "07:45",
                "attendance_nudge_time": "19:00",
                "timezone_offset_minutes": 330,
            },
        )
        assert upd.status_code == 200
        assert upd.json()["morning_brief_time"] == "07:45"
        assert upd.json()["attendance_nudge_time"] == "19:00"

        bad_time = await http.patch(
            "/api/v1/preferences",
            json={"morning_brief_time": "25:99"},
        )
        assert bad_time.status_code == 422

        # With no timetable/deadlines yet, send-now reports smart skip cleanly
        nudge_empty = await http.post(
            "/api/v1/push/daily/send-now",
            json={"kind": "attendance_nudge"},
        )
        assert nudge_empty.status_code == 200
        assert nudge_empty.json()["sent"] is False
        assert nudge_empty.json()["skipped_reason"] is not None

    await engine.dispose()
