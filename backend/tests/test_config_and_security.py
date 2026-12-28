from __future__ import annotations

import base64
from pathlib import Path

from cryptography.fernet import Fernet
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from py_vapid import Vapid02

from app.config import load_settings
from app.security import SessionManager, TokenCipher
from app.services.google_auth import validate_email_domain


def test_env_inline_comment_parsing_and_default_sqlite(tmp_path: Path, monkeypatch) -> None:
    env_file = tmp_path / ".env"
    fernet_key = Fernet.generate_key().decode()
    env_file.write_text(
        "\n".join(
            [
                "APP_ENV=development            # development | test | production",
                "COOKIE_SECURE=false            # true in prod",
                "GOOGLE_ADAPTER=mock            # real | mock",
                "POLL_INTERVAL_CLASSROOM_MIN=30",
                "ALLOWED_EMAIL_SUFFIX=.edu.in",
                f"OAUTH_TOKEN_ENCRYPTION_KEYS=k1:{fernet_key}",
                "SESSION_SECRET=unit-test-secret",
            ]
        ),
        encoding="utf-8",
    )
    for var in [
        "APP_ENV",
        "COOKIE_SECURE",
        "GOOGLE_ADAPTER",
        "CLASSHELPER_DATABASE_URL",
        "USE_EXTERNAL_DATABASE",
    ]:
        monkeypatch.delenv(var, raising=False)

    settings = load_settings(env_file)
    assert settings.app_env == "development"
    assert settings.cookie_secure is False
    assert settings.google_adapter == "mock"
    assert settings.poll_interval_classroom_min == 30
    assert settings.is_sqlite is True
    assert "sqlite+aiosqlite" in settings.database_url


def test_token_cipher_with_prefixed_keys() -> None:
    key1 = Fernet.generate_key().decode()
    key2 = Fernet.generate_key().decode()
    cipher = TokenCipher(f"v1:{key1},v2:{key2}")

    ciphertext = cipher.encrypt("super-secret-oauth-refresh-token")
    assert ciphertext != "super-secret-oauth-refresh-token"
    assert cipher.decrypt(ciphertext) == "super-secret-oauth-refresh-token"

    # Rotation compatibility: older key still decrypts
    legacy = TokenCipher(f"v2:{key2}").encrypt("older-token")
    assert cipher.decrypt(legacy) == "older-token"


def test_session_and_oauth_state_signing() -> None:
    mgr = SessionManager("test-secret-key")
    session_tok = mgr.sign_session(42)
    assert mgr.verify_session(session_tok, max_age_seconds=60) == 42
    assert mgr.verify_session(session_tok + "tamper", max_age_seconds=60) is None

    nonce, cookie_tok = mgr.create_oauth_state()
    assert mgr.verify_oauth_state(cookie_tok, nonce) is not None
    assert mgr.verify_oauth_state(cookie_tok, "wrong-nonce") is None


def test_email_domain_validation() -> None:
    assert validate_email_domain("student@iitd.edu.in", ".edu.in") is True
    assert validate_email_domain("USER@EDU.IN", ".edu.in") is True
    assert validate_email_domain("someone@gmail.com", ".edu.in") is False
    assert validate_email_domain("spoof.edu.in@gmail.com", ".edu.in") is False
    assert validate_email_domain("not-an-email", ".edu.in") is False
    assert validate_email_domain("anyone@gmail.com", "") is True


def test_real_env_vapid_keys_and_cipher_load_cleanly() -> None:
    root_env = Path(__file__).resolve().parents[2] / ".env"
    if not root_env.exists():
        return
    settings = load_settings(root_env)
    assert settings.vapid_public_key
    assert settings.vapid_private_key

    vapid = Vapid02.from_string(settings.vapid_private_key)
    raw_pub = vapid.public_key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    b64_pub = base64.urlsafe_b64encode(raw_pub).rstrip(b"=").decode()
    assert b64_pub == settings.vapid_public_key

    cipher = TokenCipher(settings.oauth_token_encryption_keys)
    assert cipher.decrypt(cipher.encrypt("probe")) == "probe"


def test_neon_database_url_normalization_strips_sslmode_and_channel_binding(
    tmp_path: Path, monkeypatch
) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text(
        "\n".join(
            [
                "APP_ENV=production",
                "DATABASE_URL=postgresql://user:pass@ep-demo-pooler.aws.neon.tech/neondb?sslmode=require&channel_binding=require",
            ]
        ),
        encoding="utf-8",
    )
    for var in ("APP_ENV", "USE_EXTERNAL_DATABASE", "DATABASE_URL", "CLASSHELPER_DATABASE_URL"):
        monkeypatch.delenv(var, raising=False)

    settings = load_settings(env_file)
    assert settings.is_sqlite is False
    assert settings.database_ssl is True
    assert settings.database_url == "postgresql+asyncpg://user:pass@ep-demo-pooler.aws.neon.tech/neondb"
