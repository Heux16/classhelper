from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from py_vapid import Vapid02
from pywebpush import WebPushException, webpush
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.models import PushSubscription

logger = logging.getLogger(__name__)


def is_push_configured(settings: Settings) -> bool:
    return bool(settings.vapid_public_key and settings.vapid_private_key and settings.vapid_subject)


def _send_single_webpush(
    subscription_info: dict[str, Any],
    payload_json: str,
    vapid_private_key: Vapid02,
    vapid_subject: str,
) -> None:
    webpush(
        subscription_info=subscription_info,
        data=payload_json,
        vapid_private_key=vapid_private_key,
        vapid_claims={"sub": vapid_subject},
        ttl=86400,
        timeout=10,
    )


async def send_push_to_user(
    session: AsyncSession,
    settings: Settings,
    user_id: int,
    payload: dict[str, Any],
) -> tuple[int, int]:
    """Send a Web Push notification to all active browser subscriptions for a user.

    Returns (delivered_count, failed_count). Stale 404/410 subscriptions are purged.
    """
    if not is_push_configured(settings):
        return 0, 0

    stmt = select(PushSubscription).where(PushSubscription.user_id == user_id)
    subscriptions = list((await session.execute(stmt)).scalars().all())
    if not subscriptions:
        return 0, 0

    try:
        vapid = Vapid02.from_string(settings.vapid_private_key)
    except Exception:
        logger.exception("Invalid VAPID_PRIVATE_KEY configuration; skipping Web Push")
        return 0, len(subscriptions)

    payload_json = json.dumps(payload)
    delivered = 0
    failed = 0
    stale_ids: list[int] = []

    for sub in subscriptions:
        sub_info = {
            "endpoint": sub.endpoint,
            "keys": {
                "p256dh": sub.p256dh,
                "auth": sub.auth,
            },
        }
        try:
            await asyncio.to_thread(
                _send_single_webpush,
                sub_info,
                payload_json,
                vapid,
                settings.vapid_subject,
            )
            delivered += 1
        except WebPushException as exc:
            status_code = exc.response.status_code if exc.response is not None else None
            if status_code in {404, 410}:
                stale_ids.append(sub.id)
                logger.info("Removing expired push subscription id=%s (HTTP %s)", sub.id, status_code)
            else:
                logger.warning("Web Push failed for subscription id=%s: %s", sub.id, exc)
            failed += 1
        except Exception as exc:
            logger.warning("Unexpected Web Push error for subscription id=%s: %s", sub.id, exc)
            failed += 1

    if stale_ids:
        for sub in subscriptions:
            if sub.id in stale_ids:
                await session.delete(sub)
        await session.commit()

    return delivered, failed
