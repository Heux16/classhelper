from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

import httpx
from py_vapid import Vapid02
from pywebpush import WebPushException, webpush
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.models import MobilePushToken, PushSubscription

logger = logging.getLogger(__name__)

EXPO_PUSH_SEND_URL = "https://exp.host/--/api/v2/push/send"


def is_push_configured(settings: Settings) -> bool:
    return bool(settings.vapid_public_key and settings.vapid_private_key and settings.vapid_subject)


def _channel_for_kind(kind: str | None) -> str:
    if kind == "morning_brief":
        return "morning-brief"
    if kind == "attendance_nudge":
        return "attendance-nudge"
    if kind in {"deadline_reminder", "new_assignment", "deadline_changed"}:
        return "deadlines"
    return "general"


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


async def _send_expo_push_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.post(
            EXPO_PUSH_SEND_URL,
            json=messages,
            headers={
                "Accept": "application/json",
                "Accept-Encoding": "gzip, deflate",
                "Content-Type": "application/json",
            },
        )
        resp.raise_for_status()
        body = resp.json()
        data = body.get("data")
        if isinstance(data, list):
            return data
        if isinstance(data, dict):
            return [data]
        return []


async def send_push_to_user(
    session: AsyncSession,
    settings: Settings,
    user_id: int,
    payload: dict[str, Any],
    *,
    errors_out: list[str] | None = None,
) -> tuple[int, int]:
    """Send a push notification to all active Web Push and mobile Expo/FCM tokens for a user.

    Returns (delivered_count, failed_count). Stale subscriptions/tokens are purged.
    """
    sub_stmt = select(PushSubscription).where(PushSubscription.user_id == user_id)
    subscriptions = list((await session.execute(sub_stmt)).scalars().all())

    mob_stmt = select(MobilePushToken).where(MobilePushToken.user_id == user_id)
    mobile_tokens = list((await session.execute(mob_stmt)).scalars().all())

    if not subscriptions and not mobile_tokens:
        if not is_push_configured(settings) and errors_out is not None:
            errors_out.append("VAPID keys are not configured on the server.")
        return 0, 0

    delivered = 0
    failed = 0
    stale_sub_ids: list[int] = []
    stale_mobile_ids: list[int] = []

    if subscriptions:
        if not is_push_configured(settings):
            if errors_out is not None:
                errors_out.append("VAPID keys are not configured on the server.")
            failed += len(subscriptions)
        else:
            vapid: Vapid02 | None = None
            try:
                vapid = Vapid02.from_string(settings.vapid_private_key)
            except Exception:
                logger.exception("Invalid VAPID_PRIVATE_KEY configuration; skipping Web Push")
                if errors_out is not None:
                    errors_out.append("Invalid VAPID private key configuration on server.")
                failed += len(subscriptions)

            if vapid is not None:
                payload_json = json.dumps(payload)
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
                            stale_sub_ids.append(sub.id)
                            logger.info(
                                "Removing expired push subscription id=%s (HTTP %s)",
                                sub.id,
                                status_code,
                            )
                            if errors_out is not None:
                                errors_out.append(
                                    f"Push subscription expired (HTTP {status_code}). Re-enable alerts in Settings."
                                )
                        else:
                            logger.warning("Web Push failed for subscription id=%s: %s", sub.id, exc)
                            if errors_out is not None:
                                body_preview = ""
                                if exc.response is not None and getattr(exc.response, "text", None):
                                    body_preview = f": {exc.response.text.strip()[:140]}"
                                errors_out.append(
                                    f"Push service rejected delivery (HTTP {status_code or 'error'}{body_preview})"
                                )
                        failed += 1
                    except Exception as exc:
                        logger.warning(
                            "Unexpected Web Push error for subscription id=%s: %s", sub.id, exc
                        )
                        if errors_out is not None:
                            errors_out.append(f"Web Push delivery error: {exc}")
                        failed += 1

    if mobile_tokens:
        title = str(payload.get("title") or "ClassHelper")
        body = str(payload.get("body") or "You have a new ClassHelper update.")
        channel_id = _channel_for_kind(
            str(payload.get("kind")) if payload.get("kind") is not None else None
        )
        messages = [
            {
                "to": row.token,
                "title": title,
                "body": body,
                "sound": "default",
                "priority": "high",
                "channelId": channel_id,
                "data": payload,
            }
            for row in mobile_tokens
        ]
        try:
            tickets = await _send_expo_push_messages(messages)
            for idx, row in enumerate(mobile_tokens):
                ticket = tickets[idx] if idx < len(tickets) else {"status": "ok"}
                if ticket.get("status") == "ok":
                    delivered += 1
                else:
                    failed += 1
                    details = ticket.get("details") or {}
                    err_code = details.get("error") if isinstance(details, dict) else None
                    if err_code == "DeviceNotRegistered":
                        stale_mobile_ids.append(row.id)
                    msg = ticket.get("message") or err_code or "Expo push rejected delivery"
                    logger.warning("Mobile push failed for token id=%s: %s", row.id, msg)
                    if errors_out is not None:
                        errors_out.append(f"Mobile push error: {msg}")
        except Exception as exc:
            logger.warning("Expo push delivery failed for user_id=%s: %s", user_id, exc)
            failed += len(mobile_tokens)
            if errors_out is not None:
                errors_out.append(f"Mobile push delivery error: {exc}")

    if stale_sub_ids or stale_mobile_ids:
        for sub in subscriptions:
            if sub.id in stale_sub_ids:
                await session.delete(sub)
        for row in mobile_tokens:
            if row.id in stale_mobile_ids:
                await session.delete(row)
        await session.commit()

    return delivered, failed
