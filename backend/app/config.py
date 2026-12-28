from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from dotenv import dotenv_values

BACKEND_DIR = Path(__file__).resolve().parents[1]
ROOT_DIR = BACKEND_DIR.parent
DEFAULT_ENV_PATH = ROOT_DIR / ".env"

_INLINE_COMMENT_RE = re.compile(r"\s+#.*$")


def _strip_inline_comment(value: str | None) -> str:
    if value is None:
        return ""
    return _INLINE_COMMENT_RE.sub("", value).strip()


def _parse_bool(value: str | None, default: bool = False) -> bool:
    cleaned = _strip_inline_comment(value).lower()
    if not cleaned:
        return default
    return cleaned in {"1", "true", "yes", "on"}


def _parse_int(value: str | None, default: int, minimum: int | None = None) -> int:
    cleaned = _strip_inline_comment(value)
    if not cleaned:
        parsed = default
    else:
        try:
            parsed = int(cleaned)
        except ValueError:
            parsed = default
    if minimum is not None:
        return max(minimum, parsed)
    return parsed


def _normalize_database_url(raw_url: str) -> tuple[str, bool]:
    """Normalize Postgres URLs for asyncpg and strip libpq-only query params like sslmode."""
    url = raw_url.strip()
    if url.startswith("postgres://"):
        url = "postgresql+asyncpg://" + url[len("postgres://") :]
    elif url.startswith("postgresql://"):
        url = "postgresql+asyncpg://" + url[len("postgresql://") :]

    if not url.startswith("postgresql+asyncpg://"):
        return url, False

    parts = urlsplit(url)
    query_items = parse_qsl(parts.query, keep_blank_values=True)
    ssl_required = "neon.tech" in (parts.hostname or "").lower()
    cleaned_query: list[tuple[str, str]] = []
    for key, val in query_items:
        low_key = key.lower()
        if low_key == "sslmode":
            if val.lower() in {"require", "verify-ca", "verify-full", "prefer"}:
                ssl_required = True
            elif val.lower() == "disable":
                ssl_required = False
            continue
        if low_key == "channel_binding":
            continue
        cleaned_query.append((key, val))

    normalized = urlunsplit(
        (parts.scheme, parts.netloc, parts.path, urlencode(cleaned_query), parts.fragment)
    )
    return normalized, ssl_required


@dataclass(frozen=True)
class Settings:
    app_env: str
    app_base_url: str
    api_base_url: str
    cors_origins: list[str]
    database_url: str
    google_oauth_client_id: str
    google_oauth_client_secret: str
    google_oauth_redirect_uri: str
    allowed_email_suffix: str
    google_adapter: str
    session_secret: str
    session_ttl_hours: int
    cookie_secure: bool
    oauth_token_encryption_keys: str
    poll_interval_classroom_min: int
    vapid_public_key: str
    vapid_private_key: str
    vapid_subject: str
    log_level: str = "INFO"
    trusted_hosts: list[str] = field(default_factory=lambda: ["localhost", "127.0.0.1"])
    gemini_api_key: str = ""
    gemini_model: str = "gemini-2.5-flash"
    gemini_timeout_seconds: int = 30
    gemini_adapter: str = "mock"
    poll_interval_gmail_min: int = 10
    database_ssl: bool = False
    cookie_samesite: Literal["lax", "none", "strict"] = "lax"

    @property
    def is_sqlite(self) -> bool:
        return self.database_url.startswith("sqlite")


def load_settings(env_path: Path | None = None) -> Settings:
    target_env = env_path or DEFAULT_ENV_PATH
    file_values: dict[str, str] = {}
    if target_env.exists():
        raw_values = dotenv_values(target_env)
        for key, val in raw_values.items():
            if val is not None:
                file_values[key] = _strip_inline_comment(val)

    def get_val(name: str, default: str = "") -> str:
        if name in os.environ:
            return _strip_inline_comment(os.environ[name])
        return file_values.get(name, default)

    app_base_url = get_val("APP_BASE_URL", "http://localhost:5173").rstrip("/")
    api_base_url = get_val("API_BASE_URL", "http://localhost:8000").rstrip("/")

    raw_cors = get_val("CORS_ORIGINS", app_base_url)
    cors_origins = [origin.strip().rstrip("/") for origin in raw_cors.split(",") if origin.strip()]
    if app_base_url and app_base_url not in cors_origins:
        cors_origins.append(app_base_url)

    raw_hosts = get_val("TRUSTED_HOSTS", "localhost,127.0.0.1")
    trusted_hosts = [h.strip() for h in raw_hosts.split(",") if h.strip()]

    app_env = get_val("APP_ENV", "development").lower()
    explicit_db_url = get_val("CLASSHELPER_DATABASE_URL", "")
    default_use_external = "true" if app_env == "production" else "false"
    use_external_db = _parse_bool(
        get_val("USE_EXTERNAL_DATABASE", default_use_external),
        default=(app_env == "production"),
    )
    external_db_url = get_val("DATABASE_URL", "")

    database_ssl = False
    if explicit_db_url:
        database_url, database_ssl = _normalize_database_url(explicit_db_url)
    elif use_external_db and external_db_url:
        database_url, database_ssl = _normalize_database_url(external_db_url)
    else:
        data_dir = BACKEND_DIR / "data"
        data_dir.mkdir(parents=True, exist_ok=True)
        db_file = (data_dir / "classhelper.db").resolve()
        database_url = f"sqlite+aiosqlite:///{db_file.as_posix()}"

    raw_samesite = get_val("COOKIE_SAMESITE", "lax").lower()
    cookie_samesite: Literal["lax", "none", "strict"] = (
        raw_samesite if raw_samesite in {"lax", "none", "strict"} else "lax"  # type: ignore[assignment]
    )

    google_adapter = get_val("GOOGLE_ADAPTER", "real").lower()
    if google_adapter not in {"real", "mock"}:
        google_adapter = "real"

    gemini_adapter = get_val("GEMINI_ADAPTER", "real").lower()
    if gemini_adapter not in {"real", "mock"}:
        gemini_adapter = "real"

    allowed_suffix = get_val("ALLOWED_EMAIL_SUFFIX", ".edu.in").strip().lower()

    return Settings(
        app_env=app_env,
        app_base_url=app_base_url,
        api_base_url=api_base_url,
        cors_origins=cors_origins,
        database_url=database_url,
        google_oauth_client_id=get_val("GOOGLE_OAUTH_CLIENT_ID", ""),
        google_oauth_client_secret=get_val("GOOGLE_OAUTH_CLIENT_SECRET", ""),
        google_oauth_redirect_uri=get_val(
            "GOOGLE_OAUTH_REDIRECT_URI",
            f"{api_base_url}/api/v1/auth/callback",
        ),
        allowed_email_suffix=allowed_suffix,
        google_adapter=google_adapter,
        session_secret=get_val("SESSION_SECRET", "dev-insecure-session-secret-change-me"),
        session_ttl_hours=_parse_int(get_val("SESSION_TTL_HOURS", "168"), default=168, minimum=1),
        cookie_secure=_parse_bool(get_val("COOKIE_SECURE", "false"), default=False),
        oauth_token_encryption_keys=get_val("OAUTH_TOKEN_ENCRYPTION_KEYS", ""),
        poll_interval_classroom_min=_parse_int(
            get_val("POLL_INTERVAL_CLASSROOM_MIN", "15"),
            default=15,
            minimum=1,
        ),
        vapid_public_key=get_val("VAPID_PUBLIC_KEY", ""),
        vapid_private_key=get_val("VAPID_PRIVATE_KEY", ""),
        vapid_subject=get_val("VAPID_SUBJECT", "mailto:admin@example.edu.in"),
        log_level=get_val("LOG_LEVEL", "INFO").upper(),
        trusted_hosts=trusted_hosts,
        gemini_api_key=get_val("GEMINI_API_KEY", ""),
        gemini_model=get_val("GEMINI_MODEL", "gemini-2.5-flash") or "gemini-2.5-flash",
        gemini_timeout_seconds=_parse_int(
            get_val("GEMINI_TIMEOUT_SECONDS", "30"),
            default=30,
            minimum=5,
        ),
        gemini_adapter=gemini_adapter,
        poll_interval_gmail_min=_parse_int(
            get_val("POLL_INTERVAL_GMAIL_MIN", "10"),
            default=10,
            minimum=1,
        ),
        database_ssl=database_ssl,
        cookie_samesite=cookie_samesite,
    )


_cached_settings: Settings | None = None


def get_settings() -> Settings:
    global _cached_settings
    if _cached_settings is None:
        _cached_settings = load_settings()
    return _cached_settings


def reset_settings_cache() -> Settings:
    global _cached_settings
    _cached_settings = load_settings()
    return _cached_settings
