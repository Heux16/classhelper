from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
from cryptography.fernet import Fernet

from app.config import Settings
from app.database import create_engine_and_sessionmaker, init_db
from app.main import create_app
from app.services.classroom_client import MockClassroomClient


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
        session_secret="ics-test-secret",
        session_ttl_hours=24,
        cookie_secure=False,
        oauth_token_encryption_keys=f"k1:{Fernet.generate_key().decode()}",
        poll_interval_classroom_min=15,
        vapid_public_key="",
        vapid_private_key="",
        vapid_subject="mailto:test@campus.edu.in",
    )


async def test_calendar_ics_feed_export_token_and_schedule_range(tmp_path: Path) -> None:
    db_path = tmp_path / "calendar_ics.db"
    settings = _make_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)

    now = datetime.now(timezone.utc)
    app = create_app(
        settings=settings,
        session_factory=session_factory,
        classroom_client=MockClassroomClient(now=now),
        enable_background_loops=False,
        run_post_login_sync=False,
    )

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as http:
        login_res = await http.get("/api/v1/auth/google/login", follow_redirects=False)
        cb_url = login_res.headers["location"].replace("http://localhost:8000", "")
        await http.get(cb_url, follow_redirects=False)
        await http.post("/api/v1/sync")

        courses = (await http.get("/api/v1/courses?semester=all")).json()["items"]
        course_id = courses[0]["id"]

        # Add manual Exam, weekly timetable slot, extra class, and holiday
        await http.post(
            "/api/v1/assignments",
            json={
                "title": "Mid-Sem Theory Exam",
                "course_id": course_id,
                "work_type": "EXAM",
                "due_at": (now + timedelta(days=3)).isoformat(),
                "has_due_time": True,
            },
        )
        slot_res = await http.post(
            "/api/v1/schedule/timetable",
            json={
                "course_id": course_id,
                "day_of_week": 0,
                "start_time": "09:00",
                "duration_hours": 2,
                "class_type": "lab",
                "room": "CC Lab",
            },
        )
        slot_id = slot_res.json()["id"]

        await http.post(
            "/api/v1/schedule/extra-classes",
            json={
                "course_id": course_id,
                "class_date": "2026-12-30",
                "start_time": "16:00",
                "duration_hours": 1,
                "class_type": "tutorial",
                "room": "Room 102",
                "note": "Revision",
            },
        )
        await http.post(
            "/api/v1/schedule/holidays",
            json={
                "start_date": "2026-12-28",
                "name": "Winter Break",
            },
        )
        await http.put(
            "/api/v1/schedule/attendance",
            json={
                "class_date": "2026-12-29",
                "timetable_slot_id": slot_id,
                "status": "present",
            },
        )

        # Range endpoint returns extra classes + attendance status map
        range_res = await http.get(
            "/api/v1/schedule/range?start=2026-12-28&end=2027-01-03"
        )
        assert range_res.status_code == 200
        range_body = range_res.json()
        assert len(range_body["extra_classes"]) == 1
        assert range_body["extra_classes"][0]["note"] == "Revision"
        assert range_body["attendance"][f"slot:{slot_id}:2026-12-29"] == "present"

        # Fetch feed URLs
        feed_info = (await http.get("/api/v1/calendar/feed-url")).json()
        feed_path = feed_info["feed_url"].replace("http://localhost:8000", "")
        deadlines_only_path = feed_info["deadlines_only_url"].replace(
            "http://localhost:8000", ""
        )

        # Public token-authenticated .ics subscription feed works WITHOUT session cookies!
        async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as anon:
            ics_res = await anon.get(feed_path)
            assert ics_res.status_code == 200
            assert "text/calendar" in ics_res.headers["content-type"]
            text = ics_res.text
            assert "BEGIN:VCALENDAR" in text
            assert "END:VCALENDAR" in text
            assert "[Exam] Mid-Sem Theory Exam" in text
            assert "Holiday: Winter Break" in text
            assert "RRULE:FREQ=WEEKLY;BYDAY=MO" in text
            assert "Extra class:" in text
            assert "LOCATION:CC Lab" in text

            # Deadlines-only feed omits recurring timetable slots
            only_res = await anon.get(deadlines_only_path)
            assert only_res.status_code == 200
            assert "[Exam] Mid-Sem Theory Exam" in only_res.text
            assert "RRULE:FREQ=WEEKLY" not in only_res.text

            # Invalid token returns 404
            bad_res = await anon.get("/api/v1/calendar/feed/not-a-valid-token.ics")
            assert bad_res.status_code == 404

        # Cookie-authenticated export.ics download works
        dl_res = await http.get("/api/v1/calendar/export.ics")
        assert dl_res.status_code == 200
        assert "attachment" in dl_res.headers.get("content-disposition", "")
        assert "BEGIN:VCALENDAR" in dl_res.text

    await engine.dispose()
