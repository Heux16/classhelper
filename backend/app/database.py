from __future__ import annotations

import json
from collections.abc import AsyncIterator
from datetime import datetime, timezone

from sqlalchemy import event, inspect, text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from app.config import Settings, get_settings


class Base(DeclarativeBase):
    pass


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def ensure_utc(dt: datetime | None) -> datetime | None:
    """Attach UTC tzinfo when SQLite returns a naive datetime."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def create_engine_and_sessionmaker(
    settings: Settings | None = None,
) -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    cfg = settings or get_settings()
    connect_args: dict[str, object] = {}
    engine_kwargs: dict[str, object] = {
        "echo": False,
        "future": True,
        "pool_pre_ping": not cfg.is_sqlite,
    }
    if cfg.is_sqlite:
        connect_args["check_same_thread"] = False
        connect_args["timeout"] = 15
    else:
        if cfg.database_ssl:
            connect_args["ssl"] = True
        engine_kwargs["pool_recycle"] = 300

    engine = create_async_engine(
        cfg.database_url,
        connect_args=connect_args,
        **engine_kwargs,
    )

    if cfg.is_sqlite:

        @event.listens_for(engine.sync_engine, "connect")
        def _set_sqlite_pragmas(dbapi_connection, _connection_record) -> None:  # type: ignore[no-untyped-def]
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON;")
            cursor.execute("PRAGMA journal_mode=WAL;")
            cursor.execute("PRAGMA busy_timeout=15000;")
            cursor.close()

    session_factory = async_sessionmaker(
        bind=engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )
    return engine, session_factory


engine, async_session_factory = create_engine_and_sessionmaker()


def _ensure_semester_columns(sync_conn) -> None:  # type: ignore[no-untyped-def]
    from app.models import DEFAULT_SEMESTERS

    inspector = inspect(sync_conn)
    table_names = set(inspector.get_table_names())

    if "courses" in table_names:
        course_cols = {col["name"] for col in inspector.get_columns("courses")}
        if "semester" not in course_cols:
            sync_conn.execute(text("ALTER TABLE courses ADD COLUMN semester VARCHAR(64)"))
            sync_conn.execute(
                text("CREATE INDEX IF NOT EXISTS ix_courses_semester ON courses (semester)")
            )
        if "is_removed" not in course_cols:
            sync_conn.execute(
                text("ALTER TABLE courses ADD COLUMN is_removed BOOLEAN NOT NULL DEFAULT FALSE")
            )
            sync_conn.execute(
                text("CREATE INDEX IF NOT EXISTS ix_courses_is_removed ON courses (is_removed)")
            )
        if "source" not in course_cols:
            sync_conn.execute(
                text("ALTER TABLE courses ADD COLUMN source VARCHAR(32) NOT NULL DEFAULT 'classroom'")
            )
            sync_conn.execute(
                text("CREATE INDEX IF NOT EXISTS ix_courses_source ON courses (source)")
            )
        if "faculty_email" not in course_cols:
            sync_conn.execute(
                text("ALTER TABLE courses ADD COLUMN faculty_email VARCHAR(320)")
            )
        if "subject_keywords" not in course_cols:
            sync_conn.execute(
                text("ALTER TABLE courses ADD COLUMN subject_keywords VARCHAR(255)")
            )

    if "assignments" in table_names:
        assign_cols = {col["name"] for col in inspector.get_columns("assignments")}
        if "source" not in assign_cols:
            sync_conn.execute(
                text("ALTER TABLE assignments ADD COLUMN source VARCHAR(32) NOT NULL DEFAULT 'classroom'")
            )
        if "manual_done" not in assign_cols:
            sync_conn.execute(
                text("ALTER TABLE assignments ADD COLUMN manual_done BOOLEAN NOT NULL DEFAULT FALSE")
            )
        if "user_edited_due" not in assign_cols:
            sync_conn.execute(
                text(
                    "ALTER TABLE assignments ADD COLUMN user_edited_due BOOLEAN NOT NULL DEFAULT FALSE"
                )
            )

    if "user_preferences" in table_names:
        pref_cols = {col["name"] for col in inspector.get_columns("user_preferences")}
        if "current_semester" not in pref_cols:
            sync_conn.execute(
                text("ALTER TABLE user_preferences ADD COLUMN current_semester VARCHAR(64)")
            )
        if "semesters_json" not in pref_cols:
            sync_conn.execute(
                text("ALTER TABLE user_preferences ADD COLUMN semesters_json JSON")
            )
        sync_conn.execute(
            text("UPDATE user_preferences SET semesters_json = :val WHERE semesters_json IS NULL"),
            {"val": json.dumps(DEFAULT_SEMESTERS)},
        )
        if "morning_brief_enabled" not in pref_cols:
            sync_conn.execute(
                text(
                    "ALTER TABLE user_preferences ADD COLUMN morning_brief_enabled BOOLEAN NOT NULL DEFAULT TRUE"
                )
            )
        if "morning_brief_time" not in pref_cols:
            sync_conn.execute(
                text(
                    "ALTER TABLE user_preferences ADD COLUMN morning_brief_time VARCHAR(5) NOT NULL DEFAULT '08:15'"
                )
            )
        if "attendance_nudge_enabled" not in pref_cols:
            sync_conn.execute(
                text(
                    "ALTER TABLE user_preferences ADD COLUMN attendance_nudge_enabled BOOLEAN NOT NULL DEFAULT TRUE"
                )
            )
        if "attendance_nudge_time" not in pref_cols:
            sync_conn.execute(
                text(
                    "ALTER TABLE user_preferences ADD COLUMN attendance_nudge_time VARCHAR(5) NOT NULL DEFAULT '18:30'"
                )
            )
        if "timezone_offset_minutes" not in pref_cols:
            sync_conn.execute(
                text(
                    "ALTER TABLE user_preferences ADD COLUMN timezone_offset_minutes INTEGER NOT NULL DEFAULT 330"
                )
            )


async def init_db(target_engine: AsyncEngine | None = None) -> None:
    # Import models so metadata is populated before create_all.
    import app.models  # noqa: F401

    eng = target_engine or engine
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.run_sync(_ensure_semester_columns)


async def get_db() -> AsyncIterator[AsyncSession]:
    async with async_session_factory() as session:
        yield session
