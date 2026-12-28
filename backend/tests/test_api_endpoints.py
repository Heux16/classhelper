from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
from cryptography.fernet import Fernet

from app.config import Settings
from app.database import create_engine_and_sessionmaker, init_db
from app.main import create_app
from app.services.classroom_client import MockClassroomClient


def _test_settings(db_path: Path) -> Settings:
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
        session_secret="api-test-secret",
        session_ttl_hours=24,
        cookie_secure=False,
        oauth_token_encryption_keys=f"k1:{Fernet.generate_key().decode()}",
        poll_interval_classroom_min=15,
        vapid_public_key="BTestPublicKey12345",
        vapid_private_key="TestPrivateKey12345",
        vapid_subject="mailto:test@campus.edu.in",
    )


async def test_domain_enforcement_in_oauth_callback(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "oauth.db"
    settings = _test_settings(db_path)
    # Force real adapter branch in callback while mocking Google HTTP calls
    real_cfg = Settings(**{**settings.__dict__, "google_adapter": "real"})
    engine, session_factory = create_engine_and_sessionmaker(real_cfg)
    await init_db(engine)

    async def fake_exchange(cfg, code):
        return {"access_token": "tok", "refresh_token": "ref", "expires_in": 3600}

    async def fake_userinfo(access_token):
        return {"sub": "g-999", "email": "outsider@gmail.com", "name": "Outsider"}

    monkeypatch.setattr("app.api.auth.exchange_code_for_tokens", fake_exchange)
    monkeypatch.setattr("app.api.auth.fetch_userinfo", fake_userinfo)

    app = create_app(
        settings=real_cfg,
        session_factory=session_factory,
        classroom_client=MockClassroomClient(),
        enable_background_loops=False,
        run_post_login_sync=False,
    )

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as client:
        login_res = await client.get("/api/v1/auth/google/login", follow_redirects=False)
        assert login_res.status_code == 302
        location = login_res.headers["location"]
        assert "accounts.google.com" in location
        # Extract nonce from query parameter
        state_param = location.split("state=")[1].split("&")[0]

        cb_res = await client.get(
            f"/api/v1/auth/callback?code=abc&state={state_param}",
            follow_redirects=False,
        )
        assert cb_res.status_code == 302
        assert "auth_error=domain_not_allowed" in cb_res.headers["location"]

    await engine.dispose()


async def test_full_authenticated_api_flow(tmp_path: Path) -> None:
    db_path = tmp_path / "api.db"
    settings = _test_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)

    fixed_now = datetime.now(timezone.utc)
    app = create_app(
        settings=settings,
        session_factory=session_factory,
        classroom_client=MockClassroomClient(now=fixed_now),
        enable_background_loops=False,
        run_post_login_sync=False,
    )

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as client:
        # Health & VAPID public key
        health = await client.get("/health")
        assert health.status_code == 200
        assert health.json() == {"status": "ok", "db": "sqlite"}

        vapid = await client.get("/api/v1/push/vapid-public-key")
        assert vapid.status_code == 200
        assert vapid.json()["configured"] is True

        # Unauthenticated /me returns 401
        unauth = await client.get("/api/v1/auth/me")
        assert unauth.status_code == 401

        # Mock OAuth login -> callback sets session cookie
        login_res = await client.get("/api/v1/auth/google/login", follow_redirects=False)
        assert login_res.status_code == 302
        cb_url = login_res.headers["location"].replace("http://localhost:8000", "")
        cb_res = await client.get(cb_url, follow_redirects=False)
        assert cb_res.status_code == 302
        assert cb_res.headers["location"] == "http://localhost:5173/"

        me = await client.get("/api/v1/auth/me")
        assert me.status_code == 200
        assert me.json()["email"].endswith(".edu.in")

        # Sync Classroom data
        sync_res = await client.post("/api/v1/sync")
        assert sync_res.status_code == 200
        assert sync_res.json()["courses"] == 2

        # Courses & mute toggle
        courses = (await client.get("/api/v1/courses")).json()["items"]
        assert len(courses) == 2
        first_course_id = courses[0]["id"]
        mute_res = await client.patch(
            f"/api/v1/courses/{first_course_id}", json={"is_muted": True}
        )
        assert mute_res.status_code == 200
        assert mute_res.json()["is_muted"] is True

        # Assignments filtering
        active_assigns = (await client.get("/api/v1/assignments?status=active")).json()["items"]
        assert len(active_assigns) == 1
        assert active_assigns[0]["derived_status"] == "due_soon"

        done_assigns = (await client.get("/api/v1/assignments?status=turned_in")).json()["items"]
        assert len(done_assigns) == 1

        # Announcements & Materials
        anns = (await client.get("/api/v1/announcements")).json()["items"]
        assert len(anns) == 1
        mats = (await client.get("/api/v1/materials")).json()["items"]
        assert len(mats) == 1

        # Notifications & mark read
        notifs = (await client.get("/api/v1/notifications")).json()
        assert len(notifs["items"]) >= 1
        notif_id = notifs["items"][0]["id"]
        mark_one = await client.post(f"/api/v1/notifications/{notif_id}/read")
        assert mark_one.status_code == 200
        mark_all = await client.post("/api/v1/notifications/read-all")
        assert mark_all.status_code == 200
        assert mark_all.json()["unread_count"] == 0

        # Push subscribe / status / unsubscribe
        sub_res = await client.post(
            "/api/v1/push/subscribe",
            json={
                "endpoint": "https://fcm.googleapis.com/fcm/send/sample",
                "keys": {"p256dh": "key-p256dh", "auth": "key-auth"},
            },
        )
        assert sub_res.status_code == 200
        assert sub_res.json()["subscription_count"] == 1

        unsub_res = await client.post(
            "/api/v1/push/unsubscribe",
            json={"endpoint": "https://fcm.googleapis.com/fcm/send/sample"},
        )
        assert unsub_res.status_code == 200
        assert unsub_res.json()["subscription_count"] == 0

        # Preferences
        pref_get = await client.get("/api/v1/preferences")
        assert pref_get.status_code == 200
        assert pref_get.json()["reminder_hours"] == [24, 2]

        pref_patch = await client.patch(
            "/api/v1/preferences",
            json={"reminder_hours": [48, 12, 2], "sync_interval_minutes": 10},
        )
        assert pref_patch.status_code == 200
        assert pref_patch.json()["reminder_hours"] == [48, 12, 2]
        assert pref_patch.json()["sync_interval_minutes"] == 10

        # Logout clears session
        logout_res = await client.post("/api/v1/auth/logout")
        assert logout_res.status_code == 200
        assert (await client.get("/api/v1/auth/me")).status_code == 401

    await engine.dispose()


async def test_push_test_endpoint_returns_error_detail_on_delivery_failure(
    tmp_path: Path, monkeypatch
) -> None:
    from types import SimpleNamespace
    from pywebpush import WebPushException

    db_path = tmp_path / "push_diag.db"
    settings = _test_settings(db_path)
    engine, session_factory = create_engine_and_sessionmaker(settings)
    await init_db(engine)

    app = create_app(
        settings=settings,
        session_factory=session_factory,
        classroom_client=MockClassroomClient(),
        enable_background_loops=False,
        run_post_login_sync=False,
    )

    monkeypatch.setattr("app.services.push_service.Vapid02.from_string", lambda _k: object())

    def fail_push(*_args, **_kwargs) -> None:
        resp = SimpleNamespace(status_code=403, text="Forbidden push endpoint")
        raise WebPushException("Forbidden", response=resp)

    monkeypatch.setattr("app.services.push_service._send_single_webpush", fail_push)

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8000") as client:
        login_res = await client.get("/api/v1/auth/google/login", follow_redirects=False)
        cb_url = login_res.headers["location"].replace("http://localhost:8000", "")
        await client.get(cb_url, follow_redirects=False)

        sub_res = await client.post(
            "/api/v1/push/subscribe",
            json={
                "endpoint": "https://fcm.googleapis.com/fcm/send/sample",
                "keys": {"p256dh": "key-p256dh", "auth": "key-auth"},
            },
        )
        assert sub_res.status_code == 200

        test_res = await client.post("/api/v1/push/test")
        assert test_res.status_code == 200
        body = test_res.json()
        assert body["delivered"] == 0
        assert body["failed"] == 1
        assert "HTTP 403" in body["detail"]
        assert "Forbidden push endpoint" in body["detail"]

    await engine.dispose()
