from __future__ import annotations

import asyncio
import logging
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import selectinload

from app.config import Settings
from app.database import ensure_utc, utcnow
from app.models import User
from app.services.daily_push_service import check_daily_push_for_user
from app.services.gmail_sync_service import sync_user_gmail
from app.services.reminder_service import check_reminders_for_user
from app.services.sync_service import sync_user_classroom

logger = logging.getLogger(__name__)


async def run_reminder_cycle(
    session_factory: async_sessionmaker[AsyncSession],
    settings: Settings,
) -> None:
    async with session_factory() as session:
        users = (await session.execute(select(User))).scalars().all()
        for user in users:
            try:
                await check_reminders_for_user(session, settings, user)
            except Exception:
                logger.exception("Reminder check failed for user_id=%s", user.id)
            try:
                await check_daily_push_for_user(session, settings, user)
            except Exception:
                logger.exception("Daily push check failed for user_id=%s", user.id)


async def run_sync_cycle(
    session_factory: async_sessionmaker[AsyncSession],
    settings: Settings,
) -> None:
    async with session_factory() as session:
        stmt = select(User).options(
            selectinload(User.oauth_token),
            selectinload(User.preferences),
        )
        users = (await session.execute(stmt)).scalars().all()
        now = utcnow()

        for user in users:
            if user.oauth_token is None and settings.google_adapter != "mock":
                continue
            interval_min = (
                user.preferences.sync_interval_minutes
                if user.preferences is not None
                else settings.poll_interval_classroom_min
            )
            last_synced = ensure_utc(user.last_synced_at)
            if last_synced is not None and (now - last_synced) < timedelta(minutes=interval_min):
                continue
            try:
                await sync_user_classroom(session, settings, user)
            except Exception:
                # Error is already recorded on user.last_sync_error
                pass
            try:
                await sync_user_gmail(session, settings, user)
            except Exception:
                logger.warning("Background Gmail sync failed for user_id=%s", user.id, exc_info=True)


async def reminder_loop(
    session_factory: async_sessionmaker[AsyncSession],
    settings: Settings,
    interval_seconds: int = 60,
) -> None:
    while True:
        try:
            await run_reminder_cycle(session_factory, settings)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Unexpected error in reminder_loop")
        await asyncio.sleep(interval_seconds)


async def classroom_sync_loop(
    session_factory: async_sessionmaker[AsyncSession],
    settings: Settings,
    interval_seconds: int = 60,
) -> None:
    while True:
        try:
            await run_sync_cycle(session_factory, settings)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Unexpected error in classroom_sync_loop")
        await asyncio.sleep(interval_seconds)
