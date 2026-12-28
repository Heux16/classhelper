from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx
from cryptography.fernet import Fernet
from sqlalchemy import select

from app.config import Settings
from app.database import create_engine_and_sessionmaker, init_db
from app.main import create_app
from app.models import Assignment, Course, Notification, OAuthToken, User, UserPreference
from app.security import TokenCipher
from app.services.classroom_client import MockClassroomClient
from app.services.gmail_client import MockGmailClient
from app.services.reminder_service import check_reminders_for_user
from app.services.sync_service import sync_user_classroom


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
        session_secret="gmail-test-secret",
        session_ttl_hours=24,
        cookie_secure=False,
        oauth_token_encryption_keys=f"k1:{Fernet.generate_key().decode()}",
        poll_interval_classroom_min=15,
        vapid_public_key="",
        vapid_private_key="",
        vapid_subject="mailto:test@campus.edu.in",
        gemini_adapter="mock",
    )


async def test_legacy_db_migrates_gmail_and_manual_edit_columns(tmp_path: Path) -> None:
    db_path = tmp_path / "legacy_gmail.db"
    conn = sqlite3.connect(db_path)
    try:
        conn.executescript(
            """
            CREATE TABLE users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                google_sub VARCHAR(128) NOT NULL UNIQUE,
                email VARCHAR(320) NOT NULL UNIQUE,
                name VARCHAR(255) NOT NULL,
                picture_url TEXT,
                initial_sync_completed BOOLEAN NOT NULL DEFAULT 0,
                last_synced_at DATETIME,
                last_sync_error TEXT,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE courses (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                google_course_id VARCHAR(128) NOT NULL,
                name VARCHAR(512) NOT NULL,
                section VARCHAR(255),
                description_heading VARCHAR(512),
                room VARCHAR(255),
                alternate_link TEXT,
                course_state VARCHAR(64) NOT NULL DEFAULT 'ACTIVE',
                color_index INTEGER NOT NULL DEFAULT 0,
                semester VARCHAR(64),
                is_muted BOOLEAN NOT NULL DEFAULT 0,
                is_removed BOOLEAN NOT NULL DEFAULT 0,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE assignments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                course_id INTEGER NOT NULL,
                google_coursework_id VARCHAR(128) NOT NULL,
                title VARCHAR(512) NOT NULL,
                description TEXT,
                work_type VARCHAR(64) NOT NULL DEFAULT 'ASSIGNMENT',
                alternate_link TEXT,
                max_points FLOAT,
                due_at DATETIME,
                has_due_time BOOLEAN NOT NULL DEFAULT 0,
                submission_state VARCHAR(64) NOT NULL DEFAULT 'CREATED',
                late BOOLEAN NOT NULL DEFAULT 0,
                assigned_grade FLOAT,
                attachments_json JSON NOT NULL DEFAULT '[]',
                google_creation_time DATETIME,
                google_update_time DATETIME,
                first_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            """
        )
        conn.commit()
    finally:
        conn.close()

    settings = _make_settings(db_path)
    engine, _ = create_engine_and_sessionmaker(settings)
    await init_db(engine)
    await engine.dispose()

    verify = sqlite3.connect(db_path)
    try:
        course_cols = {row[1] for row in verify.execute("PRAGMA table_info(courses)")}
        assign_cols = {row[1] for row in verify.execute("PRAGMA table_info(assignments)")}
        tables = {
            row[0]
            for row in verify.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )
        }
        assert {"source", "faculty_email", "subject_keywords"} <= course_cols
        assert {"source", "manual_done", "user_edited_due"} <= assign_cols
        assert "gmail_processed_messages" in tables
    finally:
        verify.close()


async def test_gmail_faculty_subject_discovery_extraction_dedup_and_purge(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "gmail_api.db"
    settings = _make_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)

    now = datetime.now(timezone.utc)
    app = create_app(
        settings=settings,
        session_factory=session_factory,
        classroom_client=MockClassroomClient(now=now),
        gmail_client=MockGmailClient(now=now),
        enable_background_loops=False,
        run_post_login_sync=False,
    )

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as http:
        login_res = await http.get("/api/v1/auth/google/login", follow_redirects=False)
        cb_url = login_res.headers["location"].replace("http://localhost:8000", "")
        await http.get(cb_url, follow_redirects=False)

        me = (await http.get("/api/v1/auth/me")).json()
        assert me["gmail_connected"] is True

        # Discover senders
        senders_res = await http.get("/api/v1/gmail/discover-senders")
        assert senders_res.status_code == 200
        sender_emails = {s["email"] for s in senders_res.json()["items"]}
        assert "prof.sharma@campus.edu.in" in sender_emails
        assert "dr.patel@campus.edu.in" in sender_emails

        # Set current semester to Sem 5
        await http.patch("/api/v1/preferences", json={"current_semester": "Sem 5"})

        # Add Gmail faculty subject for Prof. Sharma under Sem 5
        create_res = await http.post(
            "/api/v1/gmail/subjects",
            json={
                "name": "Operating Systems (Gmail)",
                "faculty_email": "prof.sharma@campus.edu.in",
                "semester": "Sem 5",
            },
        )
        assert create_res.status_code == 200
        course_id = create_res.json()["course"]["id"]
        assert create_res.json()["sync"]["new_assignments"] == 1
        assert create_res.json()["sync"]["new_materials"] == 1

        # Extracted assignment & material appear in Sem 5 queries
        assigns = (await http.get("/api/v1/assignments")).json()["items"]
        assert len(assigns) == 1
        assert assigns[0]["source"] == "gmail"
        assert "Deadlock Prevention" in assigns[0]["title"]
        assert assigns[0]["due_at"] is not None

        mats = (await http.get("/api/v1/materials")).json()["items"]
        assert len(mats) == 1
        assert "Virtual Memory" in mats[0]["description"]

        # Re-running Gmail sync deduplicates already-processed messages
        resync = (await http.post("/api/v1/gmail/sync")).json()
        assert resync["new_assignments"] == 0
        assert resync["new_materials"] == 0

        # Mark extracted Gmail assignment done and edit its deadline
        aid = assigns[0]["id"]
        new_due = (now + timedelta(hours=5)).isoformat()
        patch_res = await http.patch(
            f"/api/v1/assignments/{aid}",
            json={"is_done": True, "due_at": new_due, "has_due_time": True},
        )
        assert patch_res.status_code == 200
        patched = patch_res.json()
        assert patched["manual_done"] is True
        assert patched["user_edited_due"] is True
        assert patched["derived_status"] == "turned_in"

        # Unmark done -> returns to active due_soon
        unmark = (
            await http.patch(f"/api/v1/assignments/{aid}", json={"is_done": False})
        ).json()
        assert unmark["manual_done"] is False
        assert unmark["derived_status"] == "due_soon"

        # Deleting the Gmail subject purges everything cleanly
        del_res = await http.delete(f"/api/v1/courses/{course_id}")
        assert del_res.status_code == 200
        assert (await http.get("/api/v1/assignments?semester=all")).json()["items"] == []
        assert (await http.get("/api/v1/materials?semester=all")).json()["items"] == []

    await engine.dispose()


async def test_manual_done_stops_reminders_and_edited_due_preserved_on_sync(
    tmp_path: Path, monkeypatch
) -> None:
    db_path = tmp_path / "manual_edits.db"
    settings = _make_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)

    pushed: list[dict[str, Any]] = []

    async def fake_push(session, cfg, uid, payload):
        pushed.append(payload)
        return (1, 0)

    monkeypatch.setattr("app.services.sync_service.send_push_to_user", fake_push)
    monkeypatch.setattr("app.services.reminder_service.send_push_to_user", fake_push)

    now = datetime(2026, 12, 28, 12, 0, tzinfo=timezone.utc)
    cipher = TokenCipher(settings.oauth_token_encryption_keys)
    classroom_client = MockClassroomClient(now=now)

    async with session_factory() as session:
        user = User(google_sub="u-edit", email="edit@campus.edu.in", name="Student")
        session.add(user)
        await session.flush()
        session.add(
            OAuthToken(
                user_id=user.id,
                access_token_enc=cipher.encrypt("tok"),
                refresh_token_enc=cipher.encrypt("ref"),
                expires_at=now + timedelta(hours=1),
                scope="classroom",
            )
        )
        session.add(UserPreference(user_id=user.id, reminder_hours_json=[24, 2]))
        await session.commit()

        await sync_user_classroom(
            session, settings, user, client=classroom_client, dispatch_push=False
        )

        # Find the pending Raft Lab assignment (due in ~18h)
        raft = (
            await session.execute(
                select(Assignment).where(
                    Assignment.user_id == user.id,
                    Assignment.google_coursework_id == "cw-raft-lab",
                )
            )
        ).scalar_one()

        # Mark done manually -> check_reminders_for_user must NOT send a reminder
        raft.manual_done = True
        await session.commit()
        pushed.clear()
        assert await check_reminders_for_user(session, settings, user, now=now) == 0
        assert len(pushed) == 0

        # Unmark done and override deadline manually -> subsequent Classroom sync must preserve it
        custom_due = now + timedelta(hours=4)
        raft.manual_done = False
        raft.due_at = custom_due
        raft.has_due_time = True
        raft.user_edited_due = True
        await session.commit()

        await sync_user_classroom(
            session, settings, user, client=classroom_client, dispatch_push=False
        )
        await session.refresh(raft)
        assert raft.due_at.replace(tzinfo=timezone.utc) == custom_due
        assert raft.user_edited_due is True

    await engine.dispose()


async def test_concurrent_assignment_patch_does_not_lock_during_slow_gmail_sync(
    tmp_path: Path, monkeypatch
) -> None:
    import asyncio
    from app.services.gemini_extractor import ExtractedEmailItem
    from app.services.gmail_sync_service import sync_user_gmail

    db_path = tmp_path / "concurrent_lock.db"
    settings = _make_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)

    now = datetime.now(timezone.utc)
    classroom_client = MockClassroomClient(now=now)
    gmail_client = MockGmailClient(now=now)

    app = create_app(
        settings=settings,
        session_factory=session_factory,
        classroom_client=classroom_client,
        gmail_client=gmail_client,
        enable_background_loops=False,
        run_post_login_sync=False,
    )

    started = asyncio.Event()

    async def slow_extract(email, course_name, cfg):
        started.set()
        await asyncio.sleep(0.35)
        return ExtractedEmailItem(
            kind="assignment",
            title=email.subject,
            summary="Slow extracted summary",
            due_at=now + timedelta(days=2),
            has_due_time=False,
        )

    monkeypatch.setattr("app.services.gmail_sync_service.extract_email_item", slow_extract)

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as http:
        login_res = await http.get("/api/v1/auth/google/login", follow_redirects=False)
        cb_url = login_res.headers["location"].replace("http://localhost:8000", "")
        await http.get(cb_url, follow_redirects=False)

        await http.post("/api/v1/sync")
        assigns = (await http.get("/api/v1/assignments")).json()["items"]
        target_id = assigns[0]["id"]

        # Create a Gmail course with run_post_login_sync=False (won't sync inline here)
        async with session_factory() as bg_session:
            user = (await bg_session.execute(select(User))).scalar_one()
            bg_session.add(
                Course(
                    user_id=user.id,
                    google_course_id="gmail:slow-test",
                    name="Slow Test",
                    source="gmail",
                    faculty_email="prof.sharma@campus.edu.in",
                )
            )
            await bg_session.commit()

            sync_task = asyncio.create_task(
                sync_user_gmail(
                    bg_session,
                    settings,
                    user,
                    gmail_client=gmail_client,
                    dispatch_push=False,
                )
            )
            await started.wait()

            # Concurrent write while slow Gemini call is in flight must succeed cleanly
            patch_res = await http.patch(
                f"/api/v1/assignments/{target_id}",
                json={"is_done": True},
            )
            assert patch_res.status_code == 200
            assert patch_res.json()["manual_done"] is True

            gmail_stats = await sync_task
            assert gmail_stats["new_assignments"] == 2

    await engine.dispose()


async def test_gemini_extractor_uses_header_key_and_retries_503(monkeypatch) -> None:
    from app.services.gemini_extractor import _call_gemini_extract
    from app.services.gmail_client import ParsedEmail

    captured_requests: list[httpx.Request] = []
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        captured_requests.append(request)
        if attempts == 1:
            return httpx.Response(503, json={"error": {"message": "Service unavailable"}})
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": '{"kind":"assignment","title":"Lab 4","summary":"Submit PDF","due_at_iso":"2026-12-31T17:00:00Z","has_due_time":true}'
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
        kwargs["transport"] = mock_transport
        return orig_async_client(*args, **kwargs)

    monkeypatch.setattr("app.services.gemini_extractor.httpx.AsyncClient", patched_async_client)

    cfg = Settings(
        app_env="test",
        app_base_url="http://localhost:5173",
        api_base_url="http://localhost:8000",
        cors_origins=["http://localhost:5173"],
        database_url="sqlite+aiosqlite:///:memory:",
        google_oauth_client_id="cid",
        google_oauth_client_secret="csec",
        google_oauth_redirect_uri="http://localhost:8000/api/v1/auth/callback",
        allowed_email_suffix=".edu.in",
        google_adapter="mock",
        session_secret="sec",
        session_ttl_hours=24,
        cookie_secure=False,
        oauth_token_encryption_keys=f"k1:{Fernet.generate_key().decode()}",
        poll_interval_classroom_min=15,
        vapid_public_key="",
        vapid_private_key="",
        vapid_subject="mailto:test@campus.edu.in",
        gemini_api_key="test-gemini-secret-key",
        gemini_model="gemini-3.5-flash",
        gemini_adapter="real",
    )
    email = ParsedEmail(
        message_id="m1",
        thread_id="t1",
        subject="Lab 4",
        sender_name="Prof",
        sender_email="prof@campus.edu.in",
        received_at=datetime(2026, 12, 28, 12, 0, tzinfo=timezone.utc),
        body_text="Please submit Lab 4 by Dec 31 5 PM.",
        gmail_url="https://mail.google.com/mail/u/0/#all/t1",
    )

    result = await _call_gemini_extract(email, "OS", cfg)
    assert result is not None
    assert result.kind == "assignment"
    assert result.title == "Lab 4"
    assert attempts == 2
    for req in captured_requests:
        assert "key=" not in str(req.url)
        assert req.headers.get("x-goog-api-key") == "test-gemini-secret-key"


async def test_parse_gmail_message_strips_quoted_reply_and_heuristic_classifies_material() -> None:
    from app.services.gemini_extractor import _heuristic_extract
    from app.services.gmail_client import _b64, parse_gmail_message, strip_quoted_reply

    raw = {
        "id": "gm-dccn-reply-1",
        "threadId": "th-dccn-1",
        "internalDate": str(int(datetime(2026, 11, 18, 9, 0, tzinfo=timezone.utc).timestamp() * 1000)),
        "payload": {
            "mimeType": "multipart/mixed",
            "headers": [
                {"name": "From", "value": "Kavita Jaiswal <kavita@iiitnr.edu.in>"},
                {"name": "Subject", "value": "Re: DCCN Lecture Notes and Assignment"},
            ],
            "parts": [
                {
                    "mimeType": "text/plain",
                    "body": {
                        "data": _b64(
                            "Dear all,\n"
                            "Please find attached Unit 4 Congestion Control slides.\n"
                            "https://drive.google.com/file/d/unit4notes/view\n\n"
                            "On Tue, Nov 17, 2026 at 2:13 PM Kavita Jaiswal <kavita@iiitnr.edu.in> wrote:\n"
                            "> Please submit Assignment 2 by Nov 20, 2026.\n"
                            "> https://forms.gle/stale-old-form\n"
                        )
                    },
                },
                {
                    "mimeType": "application/pdf",
                    "filename": "Unit4_Notes.pdf",
                    "body": {"attachmentId": "att-1"},
                },
            ],
        },
    }

    parsed = parse_gmail_message(raw)
    assert "Unit 4 Congestion Control slides" in parsed.body_text
    assert "Nov 20, 2026" not in parsed.body_text
    assert "stale-old-form" not in parsed.body_text
    att_urls = {a["url"] for a in parsed.attachments}
    att_titles = {a["title"] for a in parsed.attachments}
    assert "Unit4_Notes.pdf" in att_titles
    assert "https://drive.google.com/file/d/unit4notes/view" in att_urls
    assert "https://forms.gle/stale-old-form" not in att_urls

    outlook_stripped = strip_quoted_reply(
        "Here are today's slides.\n\nFrom: Prof <p@iiitnr.edu.in>\nSent: Monday, Nov 16, 2026 10:00 AM\n> Submit by Nov 18"
    )
    assert outlook_stripped == "Here are today's slides."

    extracted = _heuristic_extract(parsed)
    assert extracted.kind == "material"
    assert extracted.due_at is None
    assert extracted.title == "Unit4 Notes"


async def test_extract_email_items_batch_packs_single_call_and_retries_429(monkeypatch) -> None:
    from app.services.gemini_extractor import extract_email_items_batch
    from app.services.gmail_client import ParsedEmail

    captured_requests: list[httpx.Request] = []
    attempts = 0
    sleep_calls: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleep_calls.append(seconds)

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        captured_requests.append(request)
        if attempts == 1:
            return httpx.Response(
                429,
                headers={"Retry-After": "2"},
                json={"error": {"message": "Quota exceeded"}},
            )
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": (
                                        '{"items":['
                                        '{"message_id":"m1","kind":"material","title":"TCP Congestion Control Notes","summary":"Slides shared.","due_at_iso":null,"has_due_time":false},'
                                        '{"message_id":"m2","kind":"assignment","title":"Socket Lab 3","summary":"Submit C code.","due_at_iso":"2026-12-30T17:00:00Z","has_due_time":true},'
                                        '{"message_id":"m3","kind":"announcement","title":"Extra Tutorial Tomorrow","summary":"Class at 4 PM.","due_at_iso":null,"has_due_time":false}'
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
        kwargs["transport"] = mock_transport
        return orig_async_client(*args, **kwargs)

    monkeypatch.setattr("app.services.gemini_extractor.httpx.AsyncClient", patched_async_client)
    monkeypatch.setattr("app.services.gemini_extractor.asyncio.sleep", fake_sleep)

    cfg = Settings(
        app_env="test",
        app_base_url="http://localhost:5173",
        api_base_url="http://localhost:8000",
        cors_origins=["http://localhost:5173"],
        database_url="sqlite+aiosqlite:///:memory:",
        google_oauth_client_id="cid",
        google_oauth_client_secret="csec",
        google_oauth_redirect_uri="http://localhost:8000/api/v1/auth/callback",
        allowed_email_suffix=".edu.in",
        google_adapter="mock",
        session_secret="sec",
        session_ttl_hours=24,
        cookie_secure=False,
        oauth_token_encryption_keys=f"k1:{Fernet.generate_key().decode()}",
        poll_interval_classroom_min=15,
        vapid_public_key="",
        vapid_private_key="",
        vapid_subject="mailto:test@campus.edu.in",
        gemini_api_key="test-gemini-secret-key",
        gemini_model="gemini-3.5-flash",
        gemini_adapter="real",
    )
    ts = datetime(2026, 12, 20, 10, 0, tzinfo=timezone.utc)
    emails = [
        ParsedEmail(
            message_id="m1",
            thread_id="t1",
            subject="Re: DCCN Lecture Notes and Assignment",
            sender_name="Prof",
            sender_email="prof@campus.edu.in",
            received_at=ts,
            body_text="Attached unit 4 TCP notes.",
            gmail_url="https://mail.google.com/mail/u/0/#all/t1",
        ),
        ParsedEmail(
            message_id="m2",
            thread_id="t2",
            subject="Socket Lab 3",
            sender_name="Prof",
            sender_email="prof@campus.edu.in",
            received_at=ts,
            body_text="Submit lab code by Dec 30 5 PM.",
            gmail_url="https://mail.google.com/mail/u/0/#all/t2",
        ),
        ParsedEmail(
            message_id="m3",
            thread_id="t3",
            subject="Extra Tutorial Tomorrow",
            sender_name="Prof",
            sender_email="prof@campus.edu.in",
            received_at=ts,
            body_text="Extra tutorial class tomorrow at 4 PM.",
            gmail_url="https://mail.google.com/mail/u/0/#all/t3",
        ),
    ]

    result = await extract_email_items_batch(emails, "DCCN", cfg)
    assert attempts == 2
    assert len(captured_requests) == 2
    assert sleep_calls == [2.0]
    assert captured_requests[1].headers.get("x-goog-api-key") == "test-gemini-secret-key"
    assert result["m1"].kind == "material"
    assert result["m1"].title == "TCP Congestion Control Notes"
    assert result["m1"].due_at is None
    assert result["m2"].kind == "assignment"
    assert result["m2"].due_at == datetime(2026, 12, 30, 17, 0, tzinfo=timezone.utc)
    assert result["m3"].kind == "announcement"


async def test_gmail_subject_rescan_and_reclassify_endpoints(tmp_path: Path) -> None:
    db_path = tmp_path / "rescan_reclassify.db"
    settings = _make_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)

    now = datetime.now(timezone.utc)
    app = create_app(
        settings=settings,
        session_factory=session_factory,
        classroom_client=MockClassroomClient(now=now),
        gmail_client=MockGmailClient(now=now),
        enable_background_loops=False,
        run_post_login_sync=False,
    )

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as http:
        login_res = await http.get("/api/v1/auth/google/login", follow_redirects=False)
        cb_url = login_res.headers["location"].replace("http://localhost:8000", "")
        await http.get(cb_url, follow_redirects=False)

        create_res = await http.post(
            "/api/v1/gmail/subjects",
            json={
                "name": "Operating Systems",
                "faculty_email": "prof.sharma@campus.edu.in",
                "semester": "Sem 5",
            },
        )
        assert create_res.status_code == 200
        course_id = create_res.json()["course"]["id"]

        # Inject a spurious misclassified assignment and processed marker to simulate legacy bug
        async with session_factory() as session:
            user = (await session.execute(select(User))).scalar_one()
            session.add(
                Assignment(
                    user_id=user.id,
                    course_id=course_id,
                    google_coursework_id=f"gmail:{course_id}:bogus-old",
                    title="Re: Bogus Lecture Notes",
                    description="Notes wrongly put in deadlines",
                    source="gmail",
                    work_type="ASSIGNMENT",
                    alternate_link="https://mail.google.com/mail/u/0/#all/bogus",
                )
            )
            await session.commit()

        before_assigns = (
            await http.get(f"/api/v1/assignments?course_id={course_id}")
        ).json()["items"]
        assert any(a["title"] == "Re: Bogus Lecture Notes" for a in before_assigns)

        # Rescan purges all existing items and re-imports cleanly from MockGmailClient
        rescan_res = await http.post(f"/api/v1/gmail/subjects/{course_id}/rescan")
        assert rescan_res.status_code == 200
        rescan_body = rescan_res.json()
        assert rescan_body["status"] == "completed"
        assert rescan_body["course_id"] == course_id

        after_assigns = (
            await http.get(f"/api/v1/assignments?course_id={course_id}")
        ).json()["items"]
        assert not any(a["title"] == "Re: Bogus Lecture Notes" for a in after_assigns)
        assert len(after_assigns) == 1
        os_assign_id = after_assigns[0]["id"]

        # Reclassify an assignment into Materials
        reclass_mat = await http.post(
            f"/api/v1/assignments/{os_assign_id}/reclassify",
            json={"target": "material"},
        )
        assert reclass_mat.status_code == 200
        assert reclass_mat.json()["ok"] is True
        assert reclass_mat.json()["target"] == "material"

        assigns_after_move = (
            await http.get(f"/api/v1/assignments?course_id={course_id}")
        ).json()["items"]
        assert len(assigns_after_move) == 0

        mats = (
            await http.get(f"/api/v1/materials?course_id={course_id}")
        ).json()["items"]
        assert len(mats) >= 2
        assert any(m["title"] == after_assigns[0]["title"] for m in mats)

        # Rescan again, then reclassify into Announcements
        rescan_again = await http.post(f"/api/v1/gmail/subjects/{course_id}/rescan")
        assert rescan_again.status_code == 200
        assigns_reimported = (
            await http.get(f"/api/v1/assignments?course_id={course_id}")
        ).json()["items"]
        assert len(assigns_reimported) == 1

        reclass_ann = await http.post(
            f"/api/v1/assignments/{assigns_reimported[0]['id']}/reclassify",
            json={"target": "announcement"},
        )
        assert reclass_ann.status_code == 200
        assert reclass_ann.json()["target"] == "announcement"

        anns = (
            await http.get(f"/api/v1/announcements?course_id={course_id}")
        ).json()["items"]
        assert len(anns) >= 1
        assert any(after_assigns[0]["title"] in a["text"] for a in anns)

        missing_res = await http.post(
            "/api/v1/assignments/999999/reclassify",
            json={"target": "material"},
        )
        assert missing_res.status_code == 404

    await engine.dispose()


async def test_manual_task_exam_viva_creation_reminders_and_delete(tmp_path: Path) -> None:
    db_path = tmp_path / "manual_tasks.db"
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

        # Create a manual Viva tied to a course, due in 5 hours
        due_soon = (now + timedelta(hours=5)).isoformat()
        viva_res = await http.post(
            "/api/v1/assignments",
            json={
                "title": "DCCN Lab Viva",
                "course_id": course_id,
                "work_type": "VIVA",
                "due_at": due_soon,
                "has_due_time": True,
                "description": "CC Lab, Units 1-4",
            },
        )
        assert viva_res.status_code == 200
        viva = viva_res.json()
        assert viva["source"] == "manual"
        assert viva["work_type"] == "VIVA"
        assert viva["derived_status"] == "due_soon"

        # Create a general Personal task (no course_id) -> auto-creates Personal & College bucket
        personal_res = await http.post(
            "/api/v1/assignments",
            json={
                "title": "Return Library Book",
                "work_type": "PERSONAL",
                "due_at": (now + timedelta(days=2)).isoformat(),
            },
        )
        assert personal_res.status_code == 200
        personal = personal_res.json()
        assert personal["source"] == "manual"
        assert personal["work_type"] == "PERSONAL"
        assert personal["course_name"] == "Personal & College"

        # Personal & College course must NOT clutter 75% attendance summary
        att_summary = (await http.get("/api/v1/schedule/attendance/summary")).json()["items"]
        assert all(item["course_name"] != "Personal & College" for item in att_summary)

        # Reminder engine automatically picks up the manual Viva due in 5 hours!
        async with session_factory() as session:
            user = (await session.execute(select(User))).scalar_one()
            rem_count = await check_reminders_for_user(
                session, settings, user, now=now, dispatch_push=False
            )
            assert rem_count >= 1
            notifs = (await session.execute(select(Notification))).scalars().all()
            assert any("DCCN Lab Viva" in n.title for n in notifs)

        # Cannot delete a Google Classroom assignment via DELETE /assignments/{id}
        all_assigns = (await http.get("/api/v1/assignments")).json()["items"]
        classroom_assign = next(a for a in all_assigns if a["source"] == "classroom")
        forbid_del = await http.delete(f"/api/v1/assignments/{classroom_assign['id']}")
        assert forbid_del.status_code == 400

        # Can mark done and delete manual task
        done_res = await http.patch(f"/api/v1/assignments/{viva['id']}", json={"is_done": True})
        assert done_res.status_code == 200
        assert done_res.json()["derived_status"] == "turned_in"

        del_res = await http.delete(f"/api/v1/assignments/{viva['id']}")
        assert del_res.status_code == 200
        after = (await http.get("/api/v1/assignments")).json()["items"]
        assert all(a["id"] != viva["id"] for a in after)

    await engine.dispose()
