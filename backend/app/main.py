from __future__ import annotations

import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.auth import router as auth_router
from app.api.calendar_ics import router as calendar_router
from app.api.classroom import router as classroom_router
from app.api.gmail import router as gmail_router
from app.api.notifications import router as notifications_router
from app.api.preferences import router as preferences_router
from app.api.push import router as push_router
from app.api.schedule import router as schedule_router
from app.config import Settings, get_settings
from app.database import async_session_factory, engine, init_db
from app.services.classroom_client import ClassroomClient
from app.services.gmail_client import GmailClient
from app.services.scheduler import classroom_sync_loop, reminder_loop

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)


def create_app(
    settings: Settings | None = None,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
    classroom_client: ClassroomClient | None = None,
    gmail_client: GmailClient | None = None,
    enable_background_loops: bool = True,
    run_post_login_sync: bool = True,
) -> FastAPI:
    cfg = settings or get_settings()
    logging.getLogger().setLevel(getattr(logging, cfg.log_level, logging.INFO))

    @asynccontextmanager
    async def lifespan(app_instance: FastAPI):
        if session_factory is None:
            await init_db(engine)

        bg_tasks: list[asyncio.Task[Any]] = []
        if enable_background_loops:
            factory = session_factory or async_session_factory
            bg_tasks.append(asyncio.create_task(reminder_loop(factory, cfg, interval_seconds=60)))
            bg_tasks.append(
                asyncio.create_task(classroom_sync_loop(factory, cfg, interval_seconds=60))
            )

        try:
            yield
        finally:
            for task in bg_tasks:
                task.cancel()
            for task in bg_tasks:
                with contextlib.suppress(asyncio.CancelledError):
                    await task

    app = FastAPI(
        title="ClassHelper API",
        version="0.1.0",
        lifespan=lifespan,
    )
    app.state.settings = cfg
    if session_factory is not None:
        app.state.session_factory = session_factory
    if classroom_client is not None:
        app.state.classroom_client = classroom_client
    if gmail_client is not None:
        app.state.gmail_client = gmail_client
    app.state.run_post_login_sync = run_post_login_sync

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/health")
    async def health() -> dict[str, str]:
        return {
            "status": "ok",
            "db": "sqlite" if cfg.is_sqlite else "postgres",
        }

    app.include_router(auth_router)
    app.include_router(classroom_router)
    app.include_router(gmail_router)
    app.include_router(notifications_router)
    app.include_router(push_router)
    app.include_router(preferences_router)
    app.include_router(schedule_router)
    app.include_router(calendar_router)

    return app


app = create_app()
