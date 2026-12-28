from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx

from app.config import Settings
from app.services.gmail_client import ParsedEmail

logger = logging.getLogger(__name__)

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"

_THREAD_PREFIX_RE = re.compile(r"^(?:\s*(?:re|fwd|fw)\s*:\s*)+", re.IGNORECASE)
_SUBMISSION_ACTION_RE = re.compile(
    r"\b("
    r"submit|submission|upload|turn\s+in|deadline|"
    r"due\s+(?:by|on|before|at)|last\s+date|complete\s+(?:by|before)|"
    r"quiz\s+(?:on|at|link)|fill\s+(?:the\s+)?form|forms\.gle|docs\.google\.com/forms"
    r")\b",
    re.IGNORECASE,
)
_STRONG_ASSIGNMENT_NOUN_RE = re.compile(
    r"\b(assignment|homework|hw|lab\s*(?:work|exercise|sheet|task)?|quiz|project\s+submission)\b",
    re.IGNORECASE,
)
_MATERIAL_SHARE_RE = re.compile(
    r"\b("
    r"slides|notes|lecture\s+notes|course\s+material|study\s+material|syllabus|"
    r"handout|reading|chapter|recording|deck|reference\s+book|ppts?|pdfs?|"
    r"attached|find\s+attached|attaching|"
    r"sharing\s+(?:the\s+)?(?:notes|slides|material|pdf|recording)"
    r")\b",
    re.IGNORECASE,
)
_PASSIVE_MARK_RE = re.compile(
    r"\b(marks|grades|score|solution|solutions|answer\s+key|rubric|attendance)\b",
    re.IGNORECASE,
)
_GENERIC_ATTACHMENT_TITLES = {
    "google drive link",
    "youtube video",
    "google form",
    "link",
}
_GREETING_STRIP_RE = re.compile(
    r"^(?:dear\s+(?:all|students|class|everyone|team)|hello\s+(?:all|students|everyone)|"
    r"hi\s+(?:all|students|everyone)|good\s+(?:morning|afternoon|evening)[,\s]*(?:all|everyone)?)[,!.: ]*",
    re.IGNORECASE,
)
_PLEASE_FIND_RE = re.compile(
    r"^(?:please\s+)?(?:find\s+attached(?:\s+herewith)?|see\s+attached|pfa)\s*[:,-]*\s*",
    re.IGNORECASE,
)
_ISO_DATE_RE = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b")
_DMY_DATE_RE = re.compile(r"\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b")
_MONTH_MAP = {
    "jan": 1,
    "january": 1,
    "feb": 2,
    "february": 2,
    "mar": 3,
    "march": 3,
    "apr": 4,
    "april": 4,
    "may": 5,
    "jun": 6,
    "june": 6,
    "jul": 7,
    "july": 7,
    "aug": 8,
    "august": 8,
    "sep": 9,
    "sept": 9,
    "september": 9,
    "oct": 10,
    "october": 10,
    "nov": 11,
    "november": 11,
    "dec": 12,
    "december": 12,
}
_MONTH_NAME_PATTERN = "|".join(sorted(_MONTH_MAP.keys(), key=len, reverse=True))
_MDY_RE = re.compile(
    rf"\b({_MONTH_NAME_PATTERN})\s+(\d{{1,2}})(?:st|nd|rd|th)?(?:,?\s+(\d{{4}}))?\b",
    re.IGNORECASE,
)
_DM_RE = re.compile(
    rf"\b(\d{{1,2}})(?:st|nd|rd|th)?\s+({_MONTH_NAME_PATTERN})(?:,?\s+(\d{{4}}))?\b",
    re.IGNORECASE,
)
_TIME_RE = re.compile(r"\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|\b(\d{1,2}):(\d{2})\b", re.IGNORECASE)


@dataclass
class ExtractedEmailItem:
    kind: str  # assignment | material | announcement | ignore
    title: str
    summary: str
    due_at: datetime | None
    has_due_time: bool


def _clean_subject_title(subject: str) -> str:
    cleaned = _THREAD_PREFIX_RE.sub("", subject.strip()).strip()
    return cleaned[:200] or "Faculty update"


def _synthesize_thread_title(email: ParsedEmail) -> str:
    """Derive a concise specific title when an email subject is a reused Re:/Fwd: thread."""
    for att in email.attachments:
        raw_name = str(att.get("title") or "").strip()
        if not raw_name or raw_name.lower() in _GENERIC_ATTACHMENT_TITLES:
            continue
        stem = Path(raw_name).stem or raw_name
        nice = re.sub(r"[_]+", " ", stem).strip()
        if len(nice) >= 4:
            return nice[:120]

    for line in email.body_text.splitlines():
        candidate = " ".join(line.split())
        if not candidate:
            continue
        candidate = _GREETING_STRIP_RE.sub("", candidate).strip()
        candidate = _PLEASE_FIND_RE.sub("", candidate).strip()
        if len(candidate) < 4:
            continue
        first_sentence = re.split(r"(?<=[.!?])\s+", candidate, maxsplit=1)[0].strip()
        trimmed = first_sentence[:120].rstrip(" .,;:")
        if len(trimmed) >= 4:
            return trimmed

    return _clean_subject_title(email.subject)


def _extract_time_parts(text: str) -> tuple[int, int, bool]:
    match = _TIME_RE.search(text)
    if not match:
        return 23, 59, False

    if match.group(3):  # 12h AM/PM
        hour = int(match.group(1))
        minute = int(match.group(2) or 0)
        ampm = match.group(3).lower()
        if ampm == "pm" and hour < 12:
            hour += 12
        elif ampm == "am" and hour == 12:
            hour = 0
        if 0 <= hour <= 23 and 0 <= minute <= 59:
            return hour, minute, True
    elif match.group(4) is not None:  # 24h HH:MM
        hour = int(match.group(4))
        minute = int(match.group(5) or 0)
        if 0 <= hour <= 23 and 0 <= minute <= 59:
            return hour, minute, True

    return 23, 59, False


def _extract_due_datetime(text: str, reference: datetime) -> tuple[datetime | None, bool]:
    hour, minute, has_time = _extract_time_parts(text)

    iso_match = _ISO_DATE_RE.search(text)
    if iso_match:
        try:
            dt = datetime(
                int(iso_match.group(1)),
                int(iso_match.group(2)),
                int(iso_match.group(3)),
                hour,
                minute,
                tzinfo=timezone.utc,
            )
            return dt, has_time
        except ValueError:
            pass

    dmy_match = _DMY_DATE_RE.search(text)
    if dmy_match:
        day, month, year_raw = (
            int(dmy_match.group(1)),
            int(dmy_match.group(2)),
            int(dmy_match.group(3)),
        )
        year = year_raw + 2000 if year_raw < 100 else year_raw
        if month > 12 and day <= 12:
            day, month = month, day
        try:
            return datetime(year, month, day, hour, minute, tzinfo=timezone.utc), has_time
        except ValueError:
            pass

    mdy_match = _MDY_RE.search(text)
    if mdy_match:
        month = _MONTH_MAP[mdy_match.group(1).lower()]
        day = int(mdy_match.group(2))
        year = int(mdy_match.group(3)) if mdy_match.group(3) else reference.year
        try:
            dt = datetime(year, month, day, hour, minute, tzinfo=timezone.utc)
            if not mdy_match.group(3) and dt < reference - timedelta(days=60):
                dt = dt.replace(year=year + 1)
            return dt, has_time
        except ValueError:
            pass

    dm_match = _DM_RE.search(text)
    if dm_match:
        day = int(dm_match.group(1))
        month = _MONTH_MAP[dm_match.group(2).lower()]
        year = int(dm_match.group(3)) if dm_match.group(3) else reference.year
        try:
            dt = datetime(year, month, day, hour, minute, tzinfo=timezone.utc)
            if not dm_match.group(3) and dt < reference - timedelta(days=60):
                dt = dt.replace(year=year + 1)
            return dt, has_time
        except ValueError:
            pass

    if re.search(r"\btomorrow\b", text, re.IGNORECASE):
        target = (reference + timedelta(days=1)).date()
        return datetime(target.year, target.month, target.day, hour, minute, tzinfo=timezone.utc), has_time

    return None, False


def _heuristic_extract(email: ParsedEmail) -> ExtractedEmailItem:
    body = email.body_text.strip()
    is_thread_reply = bool(_THREAD_PREFIX_RE.match(email.subject.strip()))
    clean_subject = _clean_subject_title(email.subject)
    title = _synthesize_thread_title(email) if is_thread_reply else clean_subject
    summary = " ".join(body.split())[:400] or title

    body_has_submission = bool(_SUBMISSION_ACTION_RE.search(body))
    subject_for_classification = "" if is_thread_reply else clean_subject
    subject_has_submission = bool(
        subject_for_classification and _SUBMISSION_ACTION_RE.search(subject_for_classification)
    )
    has_material_cue = bool(_MATERIAL_SHARE_RE.search(body)) or (
        bool(subject_for_classification) and bool(_MATERIAL_SHARE_RE.search(subject_for_classification))
    )
    has_non_form_attachment = any(a.get("type") != "form" for a in email.attachments)
    has_form_attachment = any(a.get("type") == "form" for a in email.attachments)
    has_passive_marks = bool(_PASSIVE_MARK_RE.search(body))

    has_strong_noun = bool(_STRONG_ASSIGNMENT_NOUN_RE.search(body)) or (
        bool(subject_for_classification)
        and bool(_STRONG_ASSIGNMENT_NOUN_RE.search(subject_for_classification))
    )

    is_assignment = False
    if body_has_submission or subject_has_submission or has_form_attachment:
        is_assignment = True
    elif has_strong_noun and not has_material_cue and not has_passive_marks:
        is_assignment = True

    if is_assignment:
        due_at, has_due_time = _extract_due_datetime(body, email.received_at)
        if due_at is None and subject_for_classification:
            due_at, has_due_time = _extract_due_datetime(
                subject_for_classification, email.received_at
            )
        return ExtractedEmailItem(
            kind="assignment",
            title=title,
            summary=summary,
            due_at=due_at,
            has_due_time=has_due_time,
        )

    if has_non_form_attachment or has_material_cue:
        return ExtractedEmailItem(
            kind="material",
            title=title,
            summary=summary,
            due_at=None,
            has_due_time=False,
        )

    return ExtractedEmailItem(
        kind="announcement",
        title=title,
        summary=summary,
        due_at=None,
        has_due_time=False,
    )


def _parse_iso_utc(raw: str | None) -> datetime | None:
    if not raw or not isinstance(raw, str):
        return None
    cleaned = raw.strip()
    if not cleaned or cleaned.lower() == "null":
        return None
    try:
        dt = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            return dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


async def _call_gemini_extract(
    email: ParsedEmail,
    course_name: str,
    settings: Settings,
) -> ExtractedEmailItem | None:
    attachment_names = ", ".join(a.get("title", "") for a in email.attachments if a.get("title"))
    prompt = (
        "You extract structured student coursework items from faculty emails.\n"
        f"Course: {course_name}\n"
        f"From: {email.sender_name} <{email.sender_email}>\n"
        f"Received UTC: {email.received_at.isoformat()}\n"
        f"Subject: {email.subject}\n"
        f"Attachments: {attachment_names or 'none'}\n"
        f"Body:\n{email.body_text[:4000]}\n\n"
        "Return strict JSON matching:\n"
        '{"kind": "assignment" | "material" | "announcement" | "ignore", '
        '"title": "concise title", '
        '"summary": "1-3 sentence plain summary", '
        '"due_at_iso": "ISO-8601 UTC timestamp e.g. 2026-12-30T17:00:00Z or null", '
        '"has_due_time": true or false}\n'
        "Rules:\n"
        "- Classify as assignment when students must submit/complete work, lab, quiz, or project.\n"
        "- Classify as material when sharing lecture slides, notes, syllabus, or reading PDFs without a submission task.\n"
        "- Classify as announcement for schedule/room/exam notices or general class updates.\n"
        "- Classify as ignore only if unrelated spam/auto-reply.\n"
        "- If a date has no explicit clock time, set time to 23:59:00Z and has_due_time=false."
    )

    body = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.1,
        },
    }

    models_to_try: list[str] = []
    for candidate in (
        settings.gemini_model,
        "gemini-3.5-flash-lite",
        "gemini-3.1-flash-lite",
        "gemini-2.5-flash",
    ):
        if candidate and candidate not in models_to_try:
            models_to_try.append(candidate)

    headers = {"x-goog-api-key": settings.gemini_api_key}
    async with httpx.AsyncClient(timeout=float(settings.gemini_timeout_seconds)) as client:
        for model_name in models_to_try:
            url = f"{GEMINI_API_BASE}/{model_name}:generateContent"
            for attempt in range(2):
                try:
                    resp = await client.post(url, headers=headers, json=body)
                    if resp.status_code in {429, 503}:
                        if attempt == 0:
                            await asyncio.sleep(1.0)
                            continue
                        if model_name != models_to_try[-1]:
                            break
                    if resp.status_code in {400, 404} and model_name != models_to_try[-1]:
                        break
                    resp.raise_for_status()
                    data = resp.json()
                    text_out = (
                        data.get("candidates", [{}])[0]
                        .get("content", {})
                        .get("parts", [{}])[0]
                        .get("text", "")
                    )
                    if not text_out:
                        return None
                    cleaned = re.sub(
                        r"^```(?:json)?|```$", "", text_out.strip(), flags=re.MULTILINE
                    ).strip()
                    parsed: dict[str, Any] = json.loads(cleaned)
                    kind = str(parsed.get("kind") or "announcement").lower()
                    if kind not in {"assignment", "material", "announcement", "ignore"}:
                        kind = "announcement"
                    due_at = _parse_iso_utc(parsed.get("due_at_iso"))
                    has_due_time = bool(parsed.get("has_due_time", False)) if due_at else False
                    return ExtractedEmailItem(
                        kind=kind,
                        title=str(parsed.get("title") or _clean_subject_title(email.subject))[:250],
                        summary=str(parsed.get("summary") or email.body_text[:300]).strip(),
                        due_at=due_at,
                        has_due_time=has_due_time,
                    )
                except httpx.HTTPStatusError as exc:
                    logger.warning("Gemini extraction failed on model %s: %s", model_name, exc)
                    if model_name == models_to_try[-1]:
                        return None
                    break
                except Exception as exc:
                    logger.warning("Gemini extraction failed on model %s: %s", model_name, exc)
                    if model_name == models_to_try[-1]:
                        return None
                    break

    return None


async def extract_email_item(
    email: ParsedEmail,
    course_name: str,
    settings: Settings,
) -> ExtractedEmailItem:
    if settings.gemini_adapter == "real" and settings.gemini_api_key:
        ai_result = await _call_gemini_extract(email, course_name, settings)
        if ai_result is not None:
            return ai_result
    return _heuristic_extract(email)


def _retry_after_delay(resp: httpx.Response, default_delay: float) -> float:
    raw = resp.headers.get("retry-after")
    if raw:
        try:
            parsed = float(raw)
            if parsed > 0:
                return min(15.0, max(1.0, parsed))
        except ValueError:
            pass
    return default_delay


async def _call_gemini_extract_batch(
    batch: list[ParsedEmail],
    course_name: str,
    settings: Settings,
) -> dict[str, ExtractedEmailItem]:
    if not batch:
        return {}

    payload_items = [
        {
            "message_id": email.message_id,
            "from": f"{email.sender_name} <{email.sender_email}>",
            "received_utc": email.received_at.isoformat(),
            "subject": email.subject,
            "attachments": [
                a.get("title", "") for a in email.attachments if a.get("title")
            ],
            "body": email.body_text[:1500],
        }
        for email in batch
    ]
    prompt = (
        "You extract structured student coursework items from a batch of faculty emails.\n"
        f"Course: {course_name}\n\n"
        f"Emails JSON:\n{json.dumps(payload_items, ensure_ascii=False)}\n\n"
        "Return strict JSON matching:\n"
        '{"items": [{'
        '"message_id": "exact message_id from input", '
        '"kind": "assignment" | "material" | "announcement" | "ignore", '
        '"title": "concise descriptive title", '
        '"summary": "1-3 sentence plain summary", '
        '"due_at_iso": "ISO-8601 UTC timestamp e.g. 2026-12-30T17:00:00Z or null", '
        '"has_due_time": true or false}]}\n'
        "Rules:\n"
        "- Do NOT classify an email as assignment merely because a Re:/Fwd: subject line mentions Assignment, Lab, or Exam; base classification strictly on THIS message's fresh body and attachments.\n"
        "- Classify as assignment ONLY when students must submit/complete work, a lab, quiz, form, or project task.\n"
        "- Classify as material whenever the email shares lecture slides, notes, syllabus, reading PDFs, recordings, Drive/YouTube links, or study resources without requiring a student submission.\n"
        "- Classify as announcement for marks/grades notices, schedule/room/exam updates, or general class info.\n"
        "- Classify as ignore only for unrelated spam or auto-replies.\n"
        "- If the subject is a generic Re:/Fwd: thread subject, write a specific descriptive title reflecting THIS message's topic or main attachment filename.\n"
        "- Extract due_at_iso ONLY from explicit deadlines stated in this email. If no deadline exists, set due_at_iso=null and has_due_time=false. If a date has no clock time, use 23:59:00Z and has_due_time=false."
    )
    body = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.1,
        },
    }

    models_to_try: list[str] = []
    for candidate in (
        settings.gemini_model,
        "gemini-3.5-flash-lite",
        "gemini-3.1-flash-lite",
        "gemini-2.5-flash",
    ):
        if candidate and candidate not in models_to_try:
            models_to_try.append(candidate)

    headers = {"x-goog-api-key": settings.gemini_api_key}
    backoff_schedule = (3.0,)
    by_id_email = {e.message_id: e for e in batch}
    extracted: dict[str, ExtractedEmailItem] = {}

    async with httpx.AsyncClient(timeout=float(settings.gemini_timeout_seconds)) as client:
        for model_name in models_to_try:
            url = f"{GEMINI_API_BASE}/{model_name}:generateContent"
            for attempt in range(len(backoff_schedule) + 1):
                try:
                    resp = await client.post(url, headers=headers, json=body)
                    if resp.status_code in {429, 503}:
                        if attempt < len(backoff_schedule):
                            delay = _retry_after_delay(resp, backoff_schedule[attempt])
                            logger.warning(
                                "Gemini batch rate-limited (%s) on %s, retrying in %.1fs",
                                resp.status_code,
                                model_name,
                                delay,
                            )
                            await asyncio.sleep(delay)
                            continue
                        if model_name != models_to_try[-1]:
                            logger.warning(
                                "Gemini batch quota/rate-limited (%s) on %s; trying fallback model",
                                resp.status_code,
                                model_name,
                            )
                            break
                    if resp.status_code in {400, 404} and model_name != models_to_try[-1]:
                        break
                    resp.raise_for_status()
                    data = resp.json()
                    text_out = (
                        data.get("candidates", [{}])[0]
                        .get("content", {})
                        .get("parts", [{}])[0]
                        .get("text", "")
                    )
                    if not text_out:
                        return {}
                    cleaned = re.sub(
                        r"^```(?:json)?|```$", "", text_out.strip(), flags=re.MULTILINE
                    ).strip()
                    parsed_obj: Any = json.loads(cleaned)
                    raw_items = (
                        parsed_obj.get("items")
                        if isinstance(parsed_obj, dict)
                        else parsed_obj
                    )
                    if not isinstance(raw_items, list):
                        return {}
                    for item in raw_items:
                        if not isinstance(item, dict):
                            continue
                        msg_id = str(item.get("message_id") or "").strip()
                        source_email = by_id_email.get(msg_id)
                        if source_email is None:
                            continue
                        kind = str(item.get("kind") or "announcement").lower()
                        if kind not in {"assignment", "material", "announcement", "ignore"}:
                            kind = "announcement"
                        due_at = (
                            _parse_iso_utc(item.get("due_at_iso"))
                            if kind == "assignment"
                            else None
                        )
                        has_due_time = (
                            bool(item.get("has_due_time", False)) if due_at else False
                        )
                        fallback_title = _clean_subject_title(source_email.subject)
                        extracted[msg_id] = ExtractedEmailItem(
                            kind=kind,
                            title=str(item.get("title") or fallback_title)[:250],
                            summary=str(
                                item.get("summary") or source_email.body_text[:300]
                            ).strip(),
                            due_at=due_at,
                            has_due_time=has_due_time,
                        )
                    return extracted
                except httpx.HTTPStatusError as exc:
                    logger.warning("Gemini batch extraction failed on %s: %s", model_name, exc)
                    if model_name == models_to_try[-1]:
                        return {}
                    break
                except Exception as exc:
                    logger.warning("Gemini batch extraction failed on %s: %s", model_name, exc)
                    if model_name == models_to_try[-1]:
                        return {}
                    break

    return extracted


async def extract_email_items_batch(
    emails: Sequence[ParsedEmail],
    course_name: str,
    settings: Settings,
    batch_size: int = 8,
) -> dict[str, ExtractedEmailItem]:
    email_list = list(emails)
    if not email_list:
        return {}

    results: dict[str, ExtractedEmailItem] = {}
    use_gemini = settings.gemini_adapter == "real" and bool(settings.gemini_api_key)
    chunk_size = max(1, batch_size)

    if use_gemini:
        for idx in range(0, len(email_list), chunk_size):
            if idx > 0:
                await asyncio.sleep(1.5)
            chunk = email_list[idx : idx + chunk_size]
            ai_map = await _call_gemini_extract_batch(chunk, course_name, settings)
            results.update(ai_map)

    for email in email_list:
        if email.message_id not in results:
            results[email.message_id] = _heuristic_extract(email)

    return results
