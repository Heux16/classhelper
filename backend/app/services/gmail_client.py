from __future__ import annotations

import asyncio
import base64
import html
import logging
import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from email.utils import parseaddr
from typing import Any, Protocol

import httpx

from app.config import Settings

logger = logging.getLogger(__name__)

GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me"

_URL_RE = re.compile(r"https?://[^\s<>\"')]+", re.IGNORECASE)
_STYLE_SCRIPT_RE = re.compile(r"<(script|style)\b[^>]*>.*?</\1>", re.IGNORECASE | re.DOTALL)
_BLOCK_BREAK_RE = re.compile(r"</?(br|p|div|li|tr|h[1-6])\b[^>]*>", re.IGNORECASE)
_TAG_RE = re.compile(r"<[^>]+>")
_ON_WROTE_RE = re.compile(
    r"^\s*On\s+(?=[^\n]*\d)[^\n]{8,240}(?:\n[^\n]{0,120})?\bwrote:\s*$",
    re.IGNORECASE | re.MULTILINE,
)
_ORIGINAL_MSG_RE = re.compile(
    r"^\s*-{2,}\s*Original Message\s*-{2,}\s*$",
    re.IGNORECASE | re.MULTILINE,
)
_OUTLOOK_HEADER_RE = re.compile(
    r"^\s*(?:_{10,}\s*\n\s*)?From:\s+[^\n]+\n\s*(?:Sent|Date):\s+[^\n]+",
    re.IGNORECASE | re.MULTILINE,
)
_QUOTED_HIDDEN_RE = re.compile(r"^\s*\[quoted text hidden\]\s*$", re.IGNORECASE)


def strip_quoted_reply(text: str) -> str:
    """Remove quoted email reply chains so only the sender's new content remains."""
    if not text:
        return ""
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")

    cut_at: int | None = None
    for pattern in (_ON_WROTE_RE, _ORIGINAL_MSG_RE, _OUTLOOK_HEADER_RE):
        match = pattern.search(normalized)
        if match and (cut_at is None or match.start() < cut_at):
            cut_at = match.start()

    fresh = normalized[:cut_at] if cut_at is not None else normalized
    kept_lines = [
        line
        for line in fresh.splitlines()
        if not line.lstrip().startswith(">") and not _QUOTED_HIDDEN_RE.match(line)
    ]
    cleaned = "\n".join(kept_lines)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


@dataclass
class ParsedEmail:
    message_id: str
    thread_id: str
    subject: str
    sender_name: str
    sender_email: str
    received_at: datetime
    body_text: str
    gmail_url: str
    attachments: list[dict[str, Any]] = field(default_factory=list)


def _decode_b64url(data: str) -> str:
    if not data:
        return ""
    padded = data + "=" * ((4 - len(data) % 4) % 4)
    try:
        raw = base64.urlsafe_b64decode(padded.encode("ascii"))
        return raw.decode("utf-8", errors="replace")
    except Exception:
        return ""


def _strip_html(raw_html: str) -> str:
    cleaned = _STYLE_SCRIPT_RE.sub(" ", raw_html)
    cleaned = _BLOCK_BREAK_RE.sub("\n", cleaned)
    cleaned = _TAG_RE.sub(" ", cleaned)
    cleaned = html.unescape(cleaned)
    lines = [" ".join(line.split()) for line in cleaned.splitlines()]
    return "\n".join(line for line in lines if line)


def _classify_url(url: str) -> tuple[str, str]:
    lowered = url.lower()
    if "drive.google.com" in lowered or "docs.google.com" in lowered:
        if "/forms/" in lowered or "forms.gle" in lowered:
            return "form", "Google Form"
        return "drive_file", "Google Drive link"
    if "forms.gle" in lowered:
        return "form", "Google Form"
    if "youtube.com" in lowered or "youtu.be" in lowered:
        return "youtube", "YouTube video"
    return "link", url[:80]


def _extract_links_from_text(text: str) -> list[dict[str, Any]]:
    seen: set[str] = set()
    links: list[dict[str, Any]] = []
    for match in _URL_RE.findall(text):
        url = match.rstrip(".,;:!?")
        lowered = url.lower()
        if not any(
            host in lowered
            for host in (
                "drive.google.com",
                "docs.google.com",
                "forms.gle",
                "youtube.com",
                "youtu.be",
                "classroom.google.com",
                "github.com",
            )
        ):
            continue
        if url in seen:
            continue
        seen.add(url)
        kind, title = _classify_url(url)
        links.append(
            {
                "type": kind,
                "title": title,
                "url": url,
                "thumbnail_url": None,
            }
        )
    return links


def _walk_payload_parts(
    part: dict[str, Any],
    gmail_url: str,
    plain_parts: list[str],
    html_parts: list[str],
    attachments: list[dict[str, Any]],
) -> None:
    mime = str(part.get("mimeType") or "").lower()
    filename = str(part.get("filename") or "").strip()
    body = part.get("body") or {}
    data = body.get("data")

    if filename:
        attachments.append(
            {
                "type": "drive_file" if filename.lower().endswith(".pdf") else "link",
                "title": filename,
                "url": gmail_url,
                "thumbnail_url": None,
            }
        )

    if isinstance(data, str) and data and not filename:
        decoded = _decode_b64url(data)
        if mime == "text/plain":
            plain_parts.append(decoded)
        elif mime == "text/html":
            html_parts.append(decoded)

    for child in part.get("parts") or []:
        if isinstance(child, dict):
            _walk_payload_parts(child, gmail_url, plain_parts, html_parts, attachments)


def parse_gmail_message(raw: dict[str, Any]) -> ParsedEmail:
    message_id = str(raw["id"])
    thread_id = str(raw.get("threadId") or message_id)
    gmail_url = f"https://mail.google.com/mail/u/0/#all/{thread_id}"

    payload = raw.get("payload") or {}
    headers = {
        str(h.get("name") or "").lower(): str(h.get("value") or "")
        for h in (payload.get("headers") or [])
    }
    subject = headers.get("subject", "").strip() or "(No subject)"
    sender_name, sender_email = parseaddr(headers.get("from", ""))
    sender_email = sender_email.strip().lower()
    sender_name = sender_name.strip() or sender_email

    internal_ms = raw.get("internalDate")
    if internal_ms is not None:
        try:
            received_at = datetime.fromtimestamp(int(internal_ms) / 1000.0, tz=timezone.utc)
        except (ValueError, TypeError):
            received_at = datetime.now(timezone.utc)
    else:
        received_at = datetime.now(timezone.utc)

    plain_parts: list[str] = []
    html_parts: list[str] = []
    attachments: list[dict[str, Any]] = []
    _walk_payload_parts(payload, gmail_url, plain_parts, html_parts, attachments)

    if plain_parts:
        raw_body = "\n\n".join(p.strip() for p in plain_parts if p.strip())
    elif html_parts:
        raw_body = _strip_html("\n".join(html_parts))
    else:
        raw_body = str(raw.get("snippet") or "").strip()

    body_text = strip_quoted_reply(raw_body)
    if not body_text and not raw_body.strip():
        body_text = ""

    extracted_links = _extract_links_from_text(body_text)
    existing_urls = {a["url"] for a in attachments}
    for link in extracted_links:
        if link["url"] not in existing_urls:
            attachments.append(link)
            existing_urls.add(link["url"])

    return ParsedEmail(
        message_id=message_id,
        thread_id=thread_id,
        subject=subject,
        sender_name=sender_name,
        sender_email=sender_email,
        received_at=received_at,
        body_text=body_text,
        gmail_url=gmail_url,
        attachments=attachments,
    )


class GmailClient(Protocol):
    async def list_messages(
        self, access_token: str, query: str, max_results: int = 100
    ) -> list[dict[str, Any]]: ...

    async def get_message(self, access_token: str, message_id: str) -> dict[str, Any]: ...


class GoogleGmailClient:
    """Real Gmail REST API v1 client."""

    async def list_messages(
        self, access_token: str, query: str, max_results: int = 100
    ) -> list[dict[str, Any]]:
        headers = {"Authorization": f"Bearer {access_token}"}
        messages: list[dict[str, Any]] = []
        page_token: str | None = None

        async with httpx.AsyncClient(timeout=20.0) as client:
            while len(messages) < max_results:
                remaining = max_results - len(messages)
                params: dict[str, str] = {
                    "q": query,
                    "maxResults": str(min(100, remaining)),
                }
                if page_token:
                    params["pageToken"] = page_token
                resp = await client.get(
                    f"{GMAIL_API_BASE}/messages",
                    headers=headers,
                    params=params,
                )
                resp.raise_for_status()
                payload = resp.json()
                batch = list(payload.get("messages") or [])
                if not batch:
                    break
                messages.extend(batch)
                page_token = payload.get("nextPageToken")
                if not page_token:
                    break

        return messages[:max_results]

    async def get_message(self, access_token: str, message_id: str) -> dict[str, Any]:
        headers = {"Authorization": f"Bearer {access_token}"}
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(
                f"{GMAIL_API_BASE}/messages/{message_id}",
                headers=headers,
                params={"format": "full"},
            )
            resp.raise_for_status()
            return resp.json()


def _b64(text: str) -> str:
    return base64.urlsafe_b64encode(text.encode("utf-8")).decode("ascii").rstrip("=")


class MockGmailClient:
    """Deterministic Gmail client for tests and GOOGLE_ADAPTER=mock."""

    def __init__(self, now: datetime | None = None) -> None:
        self._now = now or datetime.now(timezone.utc)
        due_dt = self._now + timedelta(hours=30)
        due_str = due_dt.strftime("%Y-%m-%d at 17:00")
        ts_recent = str(int((self._now - timedelta(hours=2)).timestamp() * 1000))
        ts_older = str(int((self._now - timedelta(hours=5)).timestamp() * 1000))

        self._messages: dict[str, dict[str, Any]] = {
            "gm-os-assign-1": {
                "id": "gm-os-assign-1",
                "threadId": "th-os-1",
                "internalDate": ts_recent,
                "payload": {
                    "mimeType": "multipart/mixed",
                    "headers": [
                        {"name": "From", "value": "Prof. Sharma <prof.sharma@campus.edu.in>"},
                        {"name": "Subject", "value": "OS Assignment 3: Deadlock Prevention"},
                    ],
                    "parts": [
                        {
                            "mimeType": "text/plain",
                            "body": {
                                "data": _b64(
                                    f"Dear students,\nPlease submit Assignment 3 on Banker's Algorithm by {due_str}.\nUpload your PDF via https://forms.gle/mock-os-submit"
                                )
                            },
                        }
                    ],
                },
            },
            "gm-os-mat-1": {
                "id": "gm-os-mat-1",
                "threadId": "th-os-2",
                "internalDate": ts_older,
                "payload": {
                    "mimeType": "multipart/mixed",
                    "headers": [
                        {"name": "From", "value": "Prof. Sharma <prof.sharma@campus.edu.in>"},
                        {"name": "Subject", "value": "Unit 4 Lecture Slides and Notes"},
                    ],
                    "parts": [
                        {
                            "mimeType": "text/plain",
                            "body": {
                                "data": _b64("Attached are today's lecture slides on Virtual Memory.")
                            },
                        },
                        {
                            "filename": "OS_Unit4_VirtualMemory.pdf",
                            "mimeType": "application/pdf",
                            "body": {"attachmentId": "att-1"},
                        },
                    ],
                },
            },
            "gm-dbms-ann-1": {
                "id": "gm-dbms-ann-1",
                "threadId": "th-dbms-1",
                "internalDate": ts_recent,
                "payload": {
                    "mimeType": "text/plain",
                    "headers": [
                        {"name": "From", "value": "Dr. Patel <dr.patel@campus.edu.in>"},
                        {"name": "Subject", "value": "DBMS Lab Room Change Tomorrow"},
                    ],
                    "body": {
                        "data": _b64("Tomorrow's DBMS lab will be held in Lab 3 instead of Lab 1 at 10 AM.")
                    },
                },
            },
        }

    async def list_messages(
        self, access_token: str, query: str, max_results: int = 30
    ) -> list[dict[str, Any]]:
        q_lower = query.lower()
        results: list[dict[str, Any]] = []
        for msg in self._messages.values():
            parsed = parse_gmail_message(msg)
            if "from:" in q_lower:
                from_tokens = re.findall(r"from:([^\s)]+)", q_lower)
                positive = [tok for tok in from_tokens if tok != "classroom.google.com"]
                if positive and not any(tok in parsed.sender_email for tok in positive):
                    continue
            results.append({"id": msg["id"], "threadId": msg["threadId"]})
            if len(results) >= max_results:
                break
        return results

    async def get_message(self, access_token: str, message_id: str) -> dict[str, Any]:
        return self._messages[message_id]


def get_gmail_client(settings: Settings) -> GmailClient:
    if settings.google_adapter == "mock":
        return MockGmailClient()
    return GoogleGmailClient()


async def fetch_parsed_messages(
    client: GmailClient,
    access_token: str,
    query: str,
    max_results: int = 100,
) -> list[ParsedEmail]:
    stubs = await client.list_messages(access_token, query=query, max_results=max_results)
    if not stubs:
        return []

    sem = asyncio.Semaphore(5)

    async def _fetch_one(msg_id: str) -> ParsedEmail | None:
        async with sem:
            try:
                raw = await client.get_message(access_token, msg_id)
                return parse_gmail_message(raw)
            except Exception:
                logger.warning("Failed to fetch Gmail message id=%s", msg_id, exc_info=True)
                return None

    fetched = await asyncio.gather(*(_fetch_one(str(s["id"])) for s in stubs if s.get("id")))
    return [m for m in fetched if m is not None]


async def discover_recent_senders(
    client: GmailClient,
    access_token: str,
    max_messages: int = 40,
) -> list[dict[str, Any]]:
    emails = await fetch_parsed_messages(
        client,
        access_token,
        query="-from:classroom.google.com -category:promotions -category:social",
        max_results=max_messages,
    )
    grouped: dict[str, dict[str, Any]] = {}
    for item in emails:
        addr = item.sender_email
        if not addr or "classroom.google.com" in addr:
            continue
        if any(skip in addr for skip in ("no-reply", "noreply", "mailer-daemon")):
            continue
        entry = grouped.get(addr)
        if entry is None:
            grouped[addr] = {
                "email": addr,
                "name": item.sender_name,
                "sample_subject": item.subject,
                "last_received_at": item.received_at.isoformat(),
                "message_count": 1,
            }
        else:
            entry["message_count"] += 1
            if item.received_at.isoformat() > entry["last_received_at"]:
                entry["last_received_at"] = item.received_at.isoformat()
                entry["sample_subject"] = item.subject

    items = list(grouped.values())
    items.sort(key=lambda x: (x["message_count"], x["last_received_at"]), reverse=True)
    return items
