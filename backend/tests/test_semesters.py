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
from app.models import Course, Notification, OAuthToken, User, UserPreference
from app.security import TokenCipher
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
        session_secret="sem-test-secret",
        session_ttl_hours=24,
        cookie_secure=False,
        oauth_token_encryption_keys=f"k1:{Fernet.generate_key().decode()}",
        poll_interval_classroom_min=15,
        vapid_public_key="",
        vapid_private_key="",
        vapid_subject="mailto:test@campus.edu.in",
    )


async def test_init_db_migrates_legacy_sqlite_tables(tmp_path: Path) -> None:
    db_path = tmp_path / "legacy.db"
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
                is_muted BOOLEAN NOT NULL DEFAULT 0,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE user_preferences (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL UNIQUE,
                reminder_hours_json JSON NOT NULL DEFAULT '[24, 2]',
                notify_new_assignments BOOLEAN NOT NULL DEFAULT 1,
                notify_deadline_changes BOOLEAN NOT NULL DEFAULT 1,
                notify_announcements BOOLEAN NOT NULL DEFAULT 1,
                notify_materials BOOLEAN NOT NULL DEFAULT 1,
                notify_reminders BOOLEAN NOT NULL DEFAULT 1,
                sync_interval_minutes INTEGER NOT NULL DEFAULT 15
            );
            INSERT INTO users (google_sub, email, name) VALUES ('s1', 'u@campus.edu.in', 'U');
            INSERT INTO user_preferences (user_id) VALUES (1);
            INSERT INTO courses (user_id, google_course_id, name) VALUES (1, 'c1', 'Old Course');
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
        pref_cols = {row[1] for row in verify.execute("PRAGMA table_info(user_preferences)")}
        assert "semester" in course_cols
        assert "is_removed" in course_cols
        assert "current_semester" in pref_cols
        assert "semesters_json" in pref_cols
        row = verify.execute(
            "SELECT current_semester, semesters_json FROM user_preferences WHERE user_id = 1"
        ).fetchone()
        assert row is not None
        assert row[0] is None
        assert "Sem 1" in row[1]
    finally:
        verify.close()


class MultiSemesterClient:
    def __init__(self, now: datetime) -> None:
        self.now = now
        self.extra_new_item = False

    async def list_courses(self, access_token: str) -> list[dict[str, Any]]:
        return [
            {"id": "c-sem5", "name": "Compiler Design", "courseState": "ACTIVE"},
            {"id": "c-sem6", "name": "Machine Learning", "courseState": "ACTIVE"},
            {"id": "c-untagged", "name": "Campus Club", "courseState": "ACTIVE"},
        ]

    async def list_coursework(self, access_token: str, course_id: str) -> list[dict[str, Any]]:
        due = self.now + timedelta(hours=12)
        items = [
            {
                "id": f"cw-{course_id}-1",
                "title": f"Homework 1 ({course_id})",
                "dueDate": {"year": due.year, "month": due.month, "day": due.day},
                "dueTime": {"hours": due.hour, "minutes": due.minute},
            }
        ]
        if self.extra_new_item:
            items.append(
                {
                    "id": f"cw-{course_id}-2",
                    "title": f"Homework 2 ({course_id})",
                    "dueDate": {"year": due.year, "month": due.month, "day": due.day},
                    "dueTime": {"hours": due.hour, "minutes": due.minute},
                }
            )
        return items

    async def list_my_submissions(self, access_token: str, course_id: str) -> list[dict[str, Any]]:
        return [{"courseWorkId": f"cw-{course_id}-1", "state": "CREATED"}]

    async def list_announcements(self, access_token: str, course_id: str) -> list[dict[str, Any]]:
        return [{"id": f"ann-{course_id}-1", "text": f"Notice in {course_id}"}]

    async def list_materials(self, access_token: str, course_id: str) -> list[dict[str, Any]]:
        return [{"id": f"mat-{course_id}-1", "title": f"Slides {course_id}"}]


async def test_semester_categorization_api_scoping_and_notifications(tmp_path: Path) -> None:
    db_path = tmp_path / "sem_api.db"
    settings = _make_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)

    now = datetime.now(timezone.utc)
    client_stub = MultiSemesterClient(now=now)
    app = create_app(
        settings=settings,
        session_factory=session_factory,
        classroom_client=client_stub,
        enable_background_loops=False,
        run_post_login_sync=False,
    )

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as http:
        login_res = await http.get("/api/v1/auth/google/login", follow_redirects=False)
        cb_url = login_res.headers["location"].replace("http://localhost:8000", "")
        await http.get(cb_url, follow_redirects=False)

        # Sync all 3 courses
        await http.post("/api/v1/sync")
        courses = (await http.get("/api/v1/courses")).json()["items"]
        by_gid = {c["google_course_id"]: c for c in courses}
        assert len(courses) == 3

        # Tag one course individually (and mute it shouldn't reset when updating semester)
        r_patch = await http.patch(
            f"/api/v1/courses/{by_gid['c-sem5']['id']}",
            json={"semester": "Sem 5", "is_muted": False},
        )
        assert r_patch.status_code == 200
        assert r_patch.json()["semester"] == "Sem 5"

        # Bulk assign Sem 6 (custom label also added automatically)
        r_bulk = await http.post(
            "/api/v1/courses/bulk-semester",
            json={"course_ids": [by_gid["c-sem6"]["id"]], "semester": "Spring 2027"},
        )
        assert r_bulk.status_code == 200
        assert r_bulk.json()["updated"] == 1
        assert r_bulk.json()["semester"] == "Spring 2027"

        # Set current semester to Spring 2027
        pref_res = await http.patch(
            "/api/v1/preferences",
            json={"current_semester": "Spring 2027"},
        )
        assert pref_res.status_code == 200
        assert pref_res.json()["current_semester"] == "Spring 2027"
        assert "Spring 2027" in pref_res.json()["semesters"]

        # Default assignment / announcement / material queries now scope to Spring 2027 only
        assigns_cur = (await http.get("/api/v1/assignments")).json()["items"]
        assert len(assigns_cur) == 1
        assert assigns_cur[0]["course_name"] == "Machine Learning"
        assert assigns_cur[0]["course_semester"] == "Spring 2027"

        anns_cur = (await http.get("/api/v1/announcements")).json()["items"]
        assert len(anns_cur) == 1
        assert anns_cur[0]["course_name"] == "Machine Learning"

        mats_cur = (await http.get("/api/v1/materials")).json()["items"]
        assert len(mats_cur) == 1
        assert mats_cur[0]["course_name"] == "Machine Learning"

        # Explicit overrides work: semester=all and semester=uncategorized
        assert len((await http.get("/api/v1/assignments?semester=all")).json()["items"]) == 3
        uncat = (await http.get("/api/v1/assignments?semester=uncategorized")).json()["items"]
        assert len(uncat) == 1
        assert uncat[0]["course_name"] == "Campus Club"

        # Incremental sync with new assignments across all 3 courses only notifies Spring 2027
        client_stub.extra_new_item = True
        sync2 = (await http.post("/api/v1/sync")).json()
        assert sync2["new_assignments"] == 3

        notifs_cur = (await http.get("/api/v1/notifications")).json()
        titles = [n["title"] for n in notifs_cur["items"]]
        assert any("Homework 2 (c-sem6)" in t for t in titles)
        assert not any("Homework 2 (c-sem5)" in t for t in titles)
        assert not any("Homework 2 (c-untagged)" in t for t in titles)

        # /auth/me unread_count matches scoped notifications
        me = (await http.get("/api/v1/auth/me")).json()
        assert me["unread_count"] == notifs_cur["unread_count"]

        # Clearing current_semester restores all 3 courses by default
        cleared = await http.patch("/api/v1/preferences", json={"current_semester": None})
        assert cleared.status_code == 200
        assert cleared.json()["current_semester"] is None
        assert len((await http.get("/api/v1/assignments")).json()["items"]) == 6

    await engine.dispose()


async def test_reminders_ignore_courses_outside_current_semester(
    tmp_path: Path, monkeypatch
) -> None:
    db_path = tmp_path / "sem_rem.db"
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
    client_stub = MultiSemesterClient(now=now)
    cipher = TokenCipher(settings.oauth_token_encryption_keys)

    async with session_factory() as session:
        user = User(google_sub="u-sem", email="s@campus.edu.in", name="Student")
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
        session.add(
            UserPreference(
                user_id=user.id,
                reminder_hours_json=[24, 2],
                current_semester="Sem 6",
            )
        )
        await session.commit()

        await sync_user_classroom(session, settings, user, client=client_stub, dispatch_push=False)
        courses = (
            (await session.execute(select(Course).where(Course.user_id == user.id)))
            .scalars()
            .all()
        )
        for c in courses:
            if c.google_course_id == "c-sem6":
                c.semester = "Sem 6"
            elif c.google_course_id == "c-sem5":
                c.semester = "Sem 5"
        await session.commit()

        pushed.clear()
        sent = await check_reminders_for_user(session, settings, user, now=now)
        assert sent == 1
        assert len(pushed) == 1
        assert "c-sem6" in pushed[0]["title"]

        notifs = (
            (
                await session.execute(
                    select(Notification).where(
                        Notification.user_id == user.id,
                        Notification.kind == "deadline_reminder",
                    )
                )
            )
            .scalars()
            .all()
        )
        assert len(notifs) == 1

    await engine.dispose()


class NextSemesterClient(MultiSemesterClient):
    def __init__(self, now: datetime) -> None:
        super().__init__(now)
        self.include_sem6_new = False

    async def list_courses(self, access_token: str) -> list[dict[str, Any]]:
        base = await super().list_courses(access_token)
        if self.include_sem6_new:
            base.append(
                {"id": "c-sem6-new", "name": "Distributed Databases", "courseState": "ACTIVE"}
            )
        return base


async def test_delete_bulk_delete_skip_sync_and_new_semester_transition(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "delete_courses.db"
    settings = _make_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)

    now = datetime.now(timezone.utc)
    client_stub = NextSemesterClient(now=now)
    app = create_app(
        settings=settings,
        session_factory=session_factory,
        classroom_client=client_stub,
        enable_background_loops=False,
        run_post_login_sync=False,
    )

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as http:
        login_res = await http.get("/api/v1/auth/google/login", follow_redirects=False)
        cb_url = login_res.headers["location"].replace("http://localhost:8000", "")
        await http.get(cb_url, follow_redirects=False)

        await http.post("/api/v1/sync")
        courses = (await http.get("/api/v1/courses")).json()["items"]
        by_gid = {c["google_course_id"]: c for c in courses}

        # Tag Sem 5 course and set current semester to Sem 5
        await http.patch(
            f"/api/v1/courses/{by_gid['c-sem5']['id']}",
            json={"semester": "Sem 5"},
        )
        await http.patch("/api/v1/preferences", json={"current_semester": "Sem 5"})

        # Delete old/unwanted courses (single delete + bulk delete)
        del1 = await http.delete(f"/api/v1/courses/{by_gid['c-untagged']['id']}")
        assert del1.status_code == 200
        assert del1.json()["deleted"] == 1

        del_bulk = await http.post(
            "/api/v1/courses/bulk-delete",
            json={"course_ids": [by_gid["c-sem6"]["id"]]},
        )
        assert del_bulk.status_code == 200
        assert del_bulk.json()["deleted"] == 1

        # Only Sem 5 course remains visible; include_removed=true exposes removed ones
        visible_courses = (await http.get("/api/v1/courses")).json()["items"]
        assert [c["google_course_id"] for c in visible_courses] == ["c-sem5"]
        all_with_removed = (await http.get("/api/v1/courses?include_removed=true")).json()["items"]
        assert len(all_with_removed) == 3

        # Even with semester=all, purged tasks/announcements/materials from deleted courses are gone
        all_assigns = (await http.get("/api/v1/assignments?semester=all")).json()["items"]
        assert [a["course_id"] for a in all_assigns] == [by_gid["c-sem5"]["id"]]

        # Incremental sync adds new assignments everywhere AND introduces a brand new Sem 6 course
        client_stub.extra_new_item = True
        client_stub.include_sem6_new = True
        sync_res = (await http.post("/api/v1/sync")).json()
        # Deleted c-sem6 & c-untagged are skipped; only c-sem5 + brand new c-sem6-new sync
        assert sync_res["courses"] == 2

        # Removed courses were NOT re-imported or notified; new Sem 6 subject arrived uncategorized
        courses_after = (await http.get("/api/v1/courses")).json()["items"]
        gids_after = {c["google_course_id"]: c for c in courses_after}
        assert set(gids_after.keys()) == {"c-sem5", "c-sem6-new"}
        assert gids_after["c-sem6-new"]["semester"] is None

        all_notifs = (await http.get("/api/v1/notifications?semester=all")).json()["items"]
        notif_titles = [n["title"] for n in all_notifs]
        assert not any("c-untagged" in t for t in notif_titles)
        assert not any("c-sem6)" in t for t in notif_titles)

        # Student moves to Sem 6: set current_semester = Sem 6 and assign new subject
        await http.patch("/api/v1/preferences", json={"current_semester": "Sem 6"})
        await http.patch(
            f"/api/v1/courses/{gids_after['c-sem6-new']['id']}",
            json={"semester": "Sem 6"},
        )
        sem6_assigns = (await http.get("/api/v1/assignments")).json()["items"]
        assert len(sem6_assigns) == 2
        assert all(a["course_name"] == "Distributed Databases" for a in sem6_assigns)

        # Restore a previously deleted course silently
        restore_res = await http.post(
            f"/api/v1/courses/{by_gid['c-sem6']['id']}/restore",
            json={"semester": "Sem 6"},
        )
        assert restore_res.status_code == 200
        assert restore_res.json()["is_removed"] is False
        assert restore_res.json()["semester"] == "Sem 6"
        restored_assigns = (await http.get("/api/v1/assignments")).json()["items"]
        assert len(restored_assigns) == 4

    await engine.dispose()
