from __future__ import annotations

import base64
from datetime import datetime, timezone
from pathlib import Path

import httpx
from cryptography.fernet import Fernet

from app.config import Settings
from app.database import create_engine_and_sessionmaker, init_db
from app.main import create_app
from app.services.attendance_math import compute_attendance_metrics
from app.services.classroom_client import MockClassroomClient


def _make_settings(db_path: Path, *, gemini_adapter: str = "mock") -> Settings:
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
        session_secret="schedule-test-secret",
        session_ttl_hours=24,
        cookie_secure=False,
        oauth_token_encryption_keys=f"k1:{Fernet.generate_key().decode()}",
        poll_interval_classroom_min=15,
        vapid_public_key="",
        vapid_private_key="",
        vapid_subject="mailto:test@campus.edu.in",
        gemini_api_key="test-vision-key" if gemini_adapter == "real" else "",
        gemini_model="gemini-3.5-flash",
        gemini_adapter=gemini_adapter,
    )


def test_attendance_75_percent_math_boundaries() -> None:
    empty = compute_attendance_metrics(0, 0, 2, unit_singular="hour", unit_plural="hours")
    assert empty["percentage"] is None
    assert empty["status"] == "none"
    assert empty["cancelled"] == 2

    # 3/4 = 75.0% exact boundary -> safe_to_miss = 0
    edge = compute_attendance_metrics(3, 1, 0, unit_singular="class", unit_plural="classes")
    assert edge["percentage"] == 75.0
    assert edge["status"] == "borderline"
    assert edge["safe_to_miss"] == 0
    assert edge["need_to_attend"] == 0

    # 9/10 = 90% -> safe to miss 2 (9/12 = 75%, 9/13 = 69.2%)
    safe = compute_attendance_metrics(9, 1, 1, unit_singular="hour", unit_plural="hours")
    assert safe["percentage"] == 90.0
    assert safe["status"] == "safe"
    assert safe["safe_to_miss"] == 2
    assert "Safe to miss 2 hours" in safe["message"]

    # 5/8 = 62.5% -> need to attend 4 (9/12 = 75%)
    danger = compute_attendance_metrics(5, 3, 2, unit_singular="hour", unit_plural="hours")
    assert danger["percentage"] == 62.5
    assert danger["status"] == "danger"
    assert danger["need_to_attend"] == 4
    assert "Attend the next 4 hours to reach 75%" in danger["message"]


async def test_timetable_validation_attendance_extra_classes_and_course_purge(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "schedule.db"
    settings = _make_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)

    app = create_app(
        settings=settings,
        session_factory=session_factory,
        classroom_client=MockClassroomClient(now=datetime.now(timezone.utc)),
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
        c1_id = courses[0]["id"]
        c2_id = courses[1]["id"]

        # Reject 1:00-2:00 PM lunch break overlap (12:00 for 2 hours crosses 13:00-14:00)
        lunch_bad = await http.post(
            "/api/v1/schedule/timetable",
            json={
                "course_id": c1_id,
                "day_of_week": 0,
                "start_time": "12:00",
                "duration_hours": 2,
                "class_type": "lab",
            },
        )
        assert lunch_bad.status_code == 422
        assert "lunch break" in lunch_bad.json()["detail"].lower()

        # Reject before 9:00 AM or past 6:00 PM
        early_bad = await http.post(
            "/api/v1/schedule/timetable",
            json={
                "course_id": c1_id,
                "day_of_week": 0,
                "start_time": "08:00",
                "duration_hours": 1,
                "class_type": "lecture",
            },
        )
        assert early_bad.status_code == 422

        # Reject Saturday (5) on weekly timetable
        sat_bad = await http.post(
            "/api/v1/schedule/timetable",
            json={
                "course_id": c1_id,
                "day_of_week": 5,
                "start_time": "10:00",
                "duration_hours": 1,
                "class_type": "lecture",
            },
        )
        assert sat_bad.status_code == 422

        # Add 1-hour lecture at 09:00-10:00 and 2-hour lab at 14:00-16:00 on Monday (0)
        slot1 = await http.post(
            "/api/v1/schedule/timetable",
            json={
                "course_id": c1_id,
                "day_of_week": 0,
                "start_time": "09:00",
                "duration_hours": 1,
                "class_type": "lecture",
                "room": "Room 204",
            },
        )
        assert slot1.status_code == 200
        slot1_id = slot1.json()["id"]
        assert slot1.json()["end_time"] == "10:00"

        slot2 = await http.post(
            "/api/v1/schedule/timetable",
            json={
                "course_id": c1_id,
                "day_of_week": 0,
                "start_time": "14:00",
                "duration_hours": 2,
                "class_type": "lab",
                "room": "CC Lab",
            },
        )
        assert slot2.status_code == 200
        slot2_id = slot2.json()["id"]
        assert slot2.json()["end_time"] == "16:00"

        # Overlapping slot at 15:00 must return 409 Conflict
        overlap = await http.post(
            "/api/v1/schedule/timetable",
            json={
                "course_id": c2_id,
                "day_of_week": 0,
                "start_time": "15:00",
                "duration_hours": 1,
                "class_type": "lecture",
            },
        )
        assert overlap.status_code == 409

        # Monday 2026-12-28 should show both slots
        day_res = (await http.get("/api/v1/schedule/day?date=2026-12-28")).json()
        assert day_res["day_name"] == "Monday"
        assert len(day_res["sessions"]) == 2

        # Mark 2-hour lab Present, 1-hour lecture Absent -> 2/3 hours (66.7%) -> need 1 hour to reach 75%
        r1 = await http.put(
            "/api/v1/schedule/attendance",
            json={
                "class_date": "2026-12-28",
                "timetable_slot_id": slot2_id,
                "status": "present",
            },
        )
        assert r1.status_code == 200
        r2 = await http.put(
            "/api/v1/schedule/attendance",
            json={
                "class_date": "2026-12-28",
                "timetable_slot_id": slot1_id,
                "status": "absent",
            },
        )
        assert r2.status_code == 200
        summary_c1 = r2.json()["course_summary"]
        assert summary_c1["by_hours"]["attended"] == 2
        assert summary_c1["by_hours"]["held"] == 3
        assert summary_c1["by_hours"]["need_to_attend"] == 1
        assert summary_c1["by_sessions"]["attended"] == 1
        assert summary_c1["by_sessions"]["held"] == 2
        assert summary_c1["by_sessions"]["percentage"] == 50.0
        assert summary_c1["by_sessions"]["need_to_attend"] == 2
        assert "Attend the next 2 classes to reach 75%" in summary_c1["by_sessions"]["message"]

        # Add an extra 1-hour class on the same Monday and mark it Cancelled (must not change held)
        extra_res = await http.post(
            "/api/v1/schedule/extra-classes",
            json={
                "course_id": c1_id,
                "class_date": "2026-12-28",
                "start_time": "17:00",
                "duration_hours": 1,
                "class_type": "tutorial",
                "room": "Room 101",
                "note": "Doubt clearing",
            },
        )
        assert extra_res.status_code == 200
        extra_id = extra_res.json()["id"]

        cancel_res = await http.put(
            "/api/v1/schedule/attendance",
            json={
                "class_date": "2026-12-28",
                "extra_class_id": extra_id,
                "status": "cancelled",
            },
        )
        assert cancel_res.status_code == 200
        assert cancel_res.json()["course_summary"]["by_hours"]["held"] == 3
        assert cancel_res.json()["course_summary"]["by_hours"]["cancelled"] == 1

        # Now mark that extra class Present -> 3/4 hours = 75.0%
        present_extra = await http.put(
            "/api/v1/schedule/attendance",
            json={
                "class_date": "2026-12-28",
                "extra_class_id": extra_id,
                "status": "present",
            },
        )
        assert present_extra.status_code == 200
        assert present_extra.json()["course_summary"]["by_hours"]["percentage"] == 75.0

        # Undo attendance back to null
        undo_res = await http.put(
            "/api/v1/schedule/attendance",
            json={
                "class_date": "2026-12-28",
                "extra_class_id": extra_id,
                "status": None,
            },
        )
        assert undo_res.status_code == 200
        assert undo_res.json()["course_summary"]["by_hours"]["held"] == 3

        # Deleting course c1 purges its timetable slots and attendance records
        del_course = await http.delete(f"/api/v1/courses/{c1_id}")
        assert del_course.status_code == 200
        tt_after = (await http.get("/api/v1/schedule/timetable")).json()["items"]
        assert all(s["course_id"] != c1_id for s in tt_after)

    await engine.dispose()


async def test_holiday_image_extraction_and_schedule_day_skipping(
    tmp_path: Path, monkeypatch
) -> None:
    db_path = tmp_path / "holidays.db"
    settings = _make_settings(db_path, gemini_adapter="real")
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)

    captured_requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append(request)
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": (
                                        '{"holidays":['
                                        '{"date":"2026-12-28","name":"Winter Break Day 1"},'
                                        '{"date":"2026-12-29","name":"Winter Break Day 2"}'
                                        ']}'
                                    )
                                }
                            ]
                        }
                    }
                ]
            },
        )

    mock_transport = httpx.MockTransport(handler)
    orig_async_client = httpx.AsyncClient

    def patched_async_client(*args, **kwargs):
        if "transport" not in kwargs:
            kwargs["transport"] = mock_transport
        return orig_async_client(*args, **kwargs)

    monkeypatch.setattr("app.services.holiday_extractor.httpx.AsyncClient", patched_async_client)

    app = create_app(
        settings=settings,
        session_factory=session_factory,
        classroom_client=MockClassroomClient(now=datetime.now(timezone.utc)),
        enable_background_loops=False,
        run_post_login_sync=False,
    )

    # Tiny valid 1x1 PNG encoded as base64 data URL
    tiny_png = base64.b64encode(
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
    ).decode("ascii")

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as http:
        login_res = await http.get("/api/v1/auth/google/login", follow_redirects=False)
        cb_url = login_res.headers["location"].replace("http://localhost:8000", "")
        await http.get(cb_url, follow_redirects=False)
        await http.post("/api/v1/sync")

        course_id = (await http.get("/api/v1/courses?semester=all")).json()["items"][0]["id"]
        await http.post(
            "/api/v1/schedule/timetable",
            json={
                "course_id": course_id,
                "day_of_week": 0,
                "start_time": "10:00",
                "duration_hours": 1,
                "class_type": "lecture",
            },
        )

        extract_res = await http.post(
            "/api/v1/schedule/holidays/extract-image",
            json={
                "image_base64": f"data:image/png;base64,{tiny_png}",
                "mime_type": "image/png",
                "default_year": 2026,
                "auto_save": True,
            },
        )
        assert extract_res.status_code == 200
        body = extract_res.json()
        assert body["saved_count"] == 2
        assert len(body["extracted"]) == 2
        assert len(captured_requests) == 1
        assert captured_requests[0].headers.get("x-goog-api-key") == "test-vision-key"

        # Monday 2026-12-28 is now marked as a holiday -> regular slot is holiday-skipped
        day_res = (await http.get("/api/v1/schedule/day?date=2026-12-28")).json()
        assert day_res["holiday"]["name"] == "Winter Break Day 1"
        assert day_res["sessions"][0]["is_holiday_skipped"] is True

        # Adding a manual multi-day holiday range works
        manual_res = await http.post(
            "/api/v1/schedule/holidays",
            json={
                "start_date": "2026-10-20",
                "end_date": "2026-10-22",
                "name": "Diwali Break",
            },
        )
        assert manual_res.status_code == 200
        assert len(manual_res.json()["items"]) == 3

        all_holidays = (await http.get("/api/v1/schedule/holidays")).json()["items"]
        assert len(all_holidays) == 5

    await engine.dispose()


async def test_holiday_extractor_falls_back_to_flash_lite_on_429(monkeypatch) -> None:
    from app.services.holiday_extractor import extract_holidays_from_image

    called_urls: list[str] = []

    async def fake_sleep(_sec: float) -> None:
        return None

    def handler(request: httpx.Request) -> httpx.Response:
        called_urls.append(str(request.url))
        if "gemini-3.5-flash:" in str(request.url):
            return httpx.Response(429, json={"error": {"message": "Quota exceeded"}})
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {"text": '{"holidays":[{"date":"2026-08-15","name":"Independence Day"}]}'}
                            ]
                        }
                    }
                ]
            },
        )

    mock_transport = httpx.MockTransport(handler)
    orig_async_client = httpx.AsyncClient

    def patched_async_client(*args, **kwargs):
        kwargs["transport"] = mock_transport
        return orig_async_client(*args, **kwargs)

    monkeypatch.setattr("app.services.holiday_extractor.httpx.AsyncClient", patched_async_client)
    monkeypatch.setattr("app.services.holiday_extractor.asyncio.sleep", fake_sleep)

    cfg = _make_settings(Path("unused.db"), gemini_adapter="real")
    tiny_png = base64.b64encode(
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
    ).decode("ascii")

    items = await extract_holidays_from_image(tiny_png, "image/png", cfg, default_year=2026)
    assert items == [{"date": "2026-08-15", "name": "Independence Day"}]
    assert any("gemini-3.5-flash:" in u for u in called_urls)
    assert any("gemini-3.5-flash-lite:" in u for u in called_urls)
