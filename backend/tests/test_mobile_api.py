from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import httpx
from cryptography.fernet import Fernet

from app.config import Settings
from app.database import create_engine_and_sessionmaker, init_db
from app.main import create_app
from app.services.classroom_client import MockClassroomClient


def _mobile_test_settings(db_path: Path) -> Settings:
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
        session_secret="mobile-test-secret",
        session_ttl_hours=24,
        cookie_secure=False,
        oauth_token_encryption_keys=f"k1:{Fernet.generate_key().decode()}",
        poll_interval_classroom_min=15,
        vapid_public_key="",
        vapid_private_key="",
        vapid_subject="mailto:test@campus.edu.in",
    )


async def test_mobile_oauth_bearer_auth_and_open_redirect_guard(tmp_path: Path) -> None:
    db_path = tmp_path / "mobile_auth.db"
    settings = _mobile_test_settings(db_path)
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
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as client:
        # 1. Valid mobile OAuth login flow
        login_res = await client.get(
            "/api/v1/auth/google/login?client=mobile&redirect_uri=classhelper://auth/callback",
            follow_redirects=False,
        )
        assert login_res.status_code == 302
        cb_res = await client.get(login_res.headers["location"], follow_redirects=False)
        assert cb_res.status_code == 302
        loc = cb_res.headers["location"]
        assert loc.startswith("classhelper://auth/callback?")
        token = parse_qs(urlparse(loc).query)["token"][0]
        assert token

        # 2. Authenticate with Authorization: Bearer token (no cookies!)
        client.cookies.clear()
        me_res = await client.get(
            "/api/v1/auth/me",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert me_res.status_code == 200
        assert me_res.json()["email"].endswith(".edu.in")

        # 3. Disallowed external redirect_uri must NOT redirect to evil domain
        evil_login = await client.get(
            "/api/v1/auth/google/login?client=mobile&redirect_uri=https://evil.example/steal",
            follow_redirects=False,
        )
        evil_cb = await client.get(evil_login.headers["location"], follow_redirects=False)
        assert evil_cb.status_code == 302
        assert evil_cb.headers["location"].startswith("classhelper://auth/callback?")

    await engine.dispose()


async def test_mobile_push_register_delivery_and_prune(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "mobile_push.db"
    settings = _mobile_test_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)

    app = create_app(
        settings=settings,
        session_factory=session_factory,
        classroom_client=MockClassroomClient(),
        enable_background_loops=False,
        run_post_login_sync=False,
    )

    sent_batches: list[list[dict]] = []

    async def fake_expo_send(messages):
        sent_batches.append(messages)
        results = []
        for msg in messages:
            if msg["to"] == "ExponentPushToken[stale-token]":
                results.append(
                    {
                        "status": "error",
                        "message": "Not registered",
                        "details": {"error": "DeviceNotRegistered"},
                    }
                )
            else:
                results.append({"status": "ok", "id": "ticket-123"})
        return results

    monkeypatch.setattr("app.services.push_service._send_expo_push_messages", fake_expo_send)

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as client:
        login_res = await client.get(
            "/api/v1/auth/google/login?client=mobile", follow_redirects=False
        )
        cb_res = await client.get(login_res.headers["location"], follow_redirects=False)
        token = parse_qs(urlparse(cb_res.headers["location"]).query)["token"][0]
        client.cookies.clear()
        headers = {"Authorization": f"Bearer {token}"}

        r1 = await client.post(
            "/api/v1/push/mobile/register",
            headers=headers,
            json={
                "token": "ExponentPushToken[valid-device]",
                "platform": "android",
                "device_name": "Pixel 9",
            },
        )
        assert r1.status_code == 200
        assert r1.json()["mobile_token_count"] == 1

        r2 = await client.post(
            "/api/v1/push/mobile/register",
            headers=headers,
            json={"token": "ExponentPushToken[stale-token]", "platform": "android"},
        )
        assert r2.status_code == 200
        assert r2.json()["mobile_token_count"] == 2

        status_res = await client.get("/api/v1/push/status", headers=headers)
        assert status_res.status_code == 200
        assert status_res.json()["mobile_token_count"] == 2
        assert status_res.json()["configured"] is True

        test_res = await client.post("/api/v1/push/test", headers=headers)
        assert test_res.status_code == 200
        assert test_res.json()["delivered"] == 1
        assert test_res.json()["failed"] == 1
        assert len(sent_batches) == 1

        # Stale token should have been auto-pruned
        after_status = await client.get("/api/v1/push/status", headers=headers)
        assert after_status.json()["mobile_token_count"] == 1

        unreg = await client.post(
            "/api/v1/push/mobile/unregister",
            headers=headers,
            json={"token": "ExponentPushToken[valid-device]"},
        )
        assert unreg.status_code == 200
        assert unreg.json()["mobile_token_count"] == 0

    await engine.dispose()


async def test_widget_summary_includes_week_calendar_today_deadlines_and_attendance(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "mobile_widget.db"
    settings = _mobile_test_settings(db_path)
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
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as client:
        login_res = await client.get(
            "/api/v1/auth/google/login?client=mobile", follow_redirects=False
        )
        cb_res = await client.get(login_res.headers["location"], follow_redirects=False)
        token = parse_qs(urlparse(cb_res.headers["location"]).query)["token"][0]
        client.cookies.clear()
        headers = {"Authorization": f"Bearer {token}"}

        # Trigger sync so mock courses exist
        sync_res = await client.post("/api/v1/sync", headers=headers)
        assert sync_res.status_code == 200

        courses_res = await client.get("/api/v1/courses", headers=headers)
        courses = [c for c in courses_res.json()["items"] if c["source"] != "manual"]
        assert len(courses) >= 2
        course_a = courses[0]
        course_b = courses[1]

        # Target a fixed Monday: 2026-08-10 (Monday)
        mon_iso = "2026-08-10"
        tue_iso = "2026-08-11"
        wed_iso = "2026-08-12"

        # Add Mon & Tue timetable slots
        slot_mon = await client.post(
            "/api/v1/schedule/timetable",
            headers=headers,
            json={
                "course_id": course_a["id"],
                "day_of_week": 0,
                "start_time": "09:00",
                "duration_hours": 1,
                "class_type": "lecture",
                "room": "LH-101",
            },
        )
        assert slot_mon.status_code == 200
        slot_mon_id = slot_mon.json()["id"]

        slot_tue = await client.post(
            "/api/v1/schedule/timetable",
            headers=headers,
            json={
                "course_id": course_b["id"],
                "day_of_week": 1,
                "start_time": "10:00",
                "duration_hours": 2,
                "class_type": "lab",
                "room": "Lab-2",
            },
        )
        assert slot_tue.status_code == 200

        # Mark Tuesday as a holiday so regular class is skipped
        hol_res = await client.post(
            "/api/v1/schedule/holidays",
            headers=headers,
            json={"start_date": tue_iso, "name": "Campus Fest"},
        )
        assert hol_res.status_code == 200

        # Add an extra class on Wednesday
        extra_res = await client.post(
            "/api/v1/schedule/extra-classes",
            headers=headers,
            json={
                "course_id": course_a["id"],
                "class_date": wed_iso,
                "start_time": "15:00",
                "duration_hours": 1,
                "class_type": "tutorial",
                "room": "CR-5",
            },
        )
        assert extra_res.status_code == 200

        # Mark Monday slot absent -> course_a at 0% (danger)
        att_res = await client.put(
            "/api/v1/schedule/attendance",
            headers=headers,
            json={
                "class_date": mon_iso,
                "timetable_slot_id": slot_mon_id,
                "status": "absent",
            },
        )
        assert att_res.status_code == 200

        # Add 2 manual deadlines on Wednesday (crunch day!)
        for idx in range(2):
            d_res = await client.post(
                "/api/v1/assignments",
                headers=headers,
                json={
                    "title": f"Midterm Exam {idx + 1}",
                    "course_id": course_a["id"],
                    "work_type": "EXAM",
                    "due_at": f"{wed_iso}T06:00:00+00:00",
                    "has_due_time": True,
                },
            )
            assert d_res.status_code == 200

        summary_res = await client.get(
            f"/api/v1/schedule/widget-summary?date={mon_iso}",
            headers=headers,
        )
        assert summary_res.status_code == 200
        data = summary_res.json()

        assert data["today_date"] == mon_iso
        assert data["today"]["day_name"] == "Monday"
        assert len(data["today"]["sessions"]) == 1
        assert data["today"]["sessions"][0]["attendance_status"] == "absent"

        # Week calendar has all 7 days Mon..Sun
        week = data["week"]
        assert week["start_date"] == mon_iso
        assert week["end_date"] == "2026-08-16"
        assert len(week["days"]) == 7

        # Tuesday holiday skips regular class
        tue_day = week["days"][1]
        assert tue_day["date"] == tue_iso
        assert tue_day["holiday"]["name"] == "Campus Fest"
        assert tue_day["classes"] == []

        # Wednesday has extra class + 2 deadlines -> crunch_day = True
        wed_day = week["days"][2]
        assert wed_day["date"] == wed_iso
        assert len(wed_day["classes"]) == 1
        assert wed_day["classes"][0]["kind"] == "extra"
        assert len(wed_day["deadlines"]) == 2
        assert wed_day["crunch_day"] is True

        # Attendance highlights danger course first
        att = data["attendance"]
        assert att["low_count"] == 1
        assert att["courses"][0]["course_id"] == course_a["id"]
        assert att["courses"][0]["by_sessions"]["status"] == "danger"

    await engine.dispose()
