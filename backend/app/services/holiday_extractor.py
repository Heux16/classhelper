from __future__ import annotations

import asyncio
import base64
import json
import logging
import re
from datetime import datetime, timedelta
from typing import Any

import httpx

from app.config import Settings

logger = logging.getLogger(__name__)

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"
ALLOWED_MIME_TYPES = {
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/webp",
    "image/gif",
    "application/pdf",
}
MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB


def _clean_base64_and_mime(raw_b64: str, mime_type: str) -> tuple[str, str]:
    cleaned = raw_b64.strip()
    resolved_mime = (mime_type or "").strip().lower()

    if cleaned.startswith("data:"):
        header, _, payload = cleaned.partition(",")
        cleaned = payload.strip()
        mime_match = re.match(r"^data:([^;]+);base64$", header.strip(), re.IGNORECASE)
        if mime_match:
            resolved_mime = mime_match.group(1).lower()

    if resolved_mime == "image/jpg":
        resolved_mime = "image/jpeg"

    if resolved_mime not in ALLOWED_MIME_TYPES:
        raise ValueError(
            "Unsupported file type. Upload a PNG, JPEG, WebP, GIF, or PDF holiday list."
        )

    cleaned = re.sub(r"\s+", "", cleaned)
    if not cleaned:
        raise ValueError("Uploaded image data is empty.")

    try:
        raw_bytes = base64.b64decode(cleaned, validate=True)
    except Exception as exc:
        raise ValueError("Uploaded file is not valid base64 image data.") from exc

    if len(raw_bytes) > MAX_IMAGE_BYTES:
        raise ValueError("Uploaded file exceeds the 10 MB limit.")

    return cleaned, resolved_mime


def _normalize_extracted_holidays(
    raw_items: list[Any], default_year: int
) -> list[dict[str, str]]:
    by_date: dict[str, str] = {}

    for entry in raw_items:
        if not isinstance(entry, dict):
            continue
        name = " ".join(str(entry.get("name") or "").split()).strip()[:200]
        if not name:
            continue

        start_raw = str(entry.get("date") or entry.get("start_date") or "").strip()
        end_raw = str(entry.get("end_date") or "").strip()

        parsed_start = _parse_date(start_raw, default_year)
        if parsed_start is None:
            continue

        parsed_end = _parse_date(end_raw, default_year) if end_raw else parsed_start
        if parsed_end is None or parsed_end < parsed_start:
            parsed_end = parsed_start

        # Guard against malformed huge spans
        span_days = min((parsed_end - parsed_start).days, 31)
        for offset in range(span_days + 1):
            day = parsed_start + timedelta(days=offset)
            iso = day.strftime("%Y-%m-%d")
            if iso not in by_date:
                by_date[iso] = name

    return [{"date": d, "name": by_date[d]} for d in sorted(by_date.keys())]


def _parse_date(raw: str, default_year: int) -> datetime | None:
    if not raw:
        return None
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%Y/%m/%d", "%d %b %Y", "%d %B %Y", "%b %d, %Y", "%B %d, %Y"):
        try:
            return datetime.strptime(raw, fmt)
        except ValueError:
            continue
    for fmt in ("%d %b", "%d %B", "%b %d", "%B %d"):
        try:
            dt = datetime.strptime(raw, fmt)
            return dt.replace(year=default_year)
        except ValueError:
            continue
    return None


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


async def extract_holidays_from_image(
    image_base64: str,
    mime_type: str,
    settings: Settings,
    *,
    default_year: int | None = None,
) -> list[dict[str, str]]:
    """Extract academic holidays from an uploaded image or PDF using Gemini Vision."""
    clean_b64, resolved_mime = _clean_base64_and_mime(image_base64, mime_type)
    year = default_year or datetime.now().year

    if settings.gemini_adapter != "real" or not settings.gemini_api_key:
        return [
            {"date": f"{year}-01-26", "name": "Republic Day"},
            {"date": f"{year}-03-14", "name": "Holi"},
            {"date": f"{year}-08-15", "name": "Independence Day"},
            {"date": f"{year}-10-02", "name": "Gandhi Jayanti"},
        ]

    prompt = (
        "You are reading a college or university academic holiday list image/document.\n"
        f"If a holiday date does not print a year, assume year {year}.\n"
        "Extract EVERY official holiday / vacation day shown in the table or calendar.\n"
        "Return strict JSON matching:\n"
        '{"holidays": [{"date": "YYYY-MM-DD", "name": "Holiday name"}]}\n'
        "Rules:\n"
        "- Expand multi-day holiday ranges (e.g., Diwali Break Oct 20 - Oct 22) into one entry per calendar date.\n"
        "- Include gazetted/institute holidays and vacation breaks; ignore footnotes or signature lines.\n"
        "- Use exact ISO YYYY-MM-DD dates and concise clean holiday names."
    )

    body = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {
                        "inline_data": {
                            "mime_type": resolved_mime,
                            "data": clean_b64,
                        }
                    },
                ]
            }
        ],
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
    backoff_schedule = (2.0,)
    last_error = "Gemini Vision could not extract holidays from this image."

    async with httpx.AsyncClient(timeout=max(30.0, float(settings.gemini_timeout_seconds))) as client:
        for model_name in models_to_try:
            url = f"{GEMINI_API_BASE}/{model_name}:generateContent"
            for attempt in range(len(backoff_schedule) + 1):
                try:
                    resp = await client.post(url, headers=headers, json=body)
                    if resp.status_code in {429, 503}:
                        if attempt < len(backoff_schedule):
                            delay = _retry_after_delay(resp, backoff_schedule[attempt])
                            logger.warning(
                                "Gemini holiday vision rate-limited (%s) on %s, retrying in %.1fs",
                                resp.status_code,
                                model_name,
                                delay,
                            )
                            await asyncio.sleep(delay)
                            continue
                        if model_name != models_to_try[-1]:
                            logger.warning(
                                "Gemini holiday vision quota/rate-limited (%s) on %s; trying fallback model",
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
                        raise RuntimeError("Gemini returned an empty response for this image.")
                    cleaned = re.sub(
                        r"^```(?:json)?|```$", "", text_out.strip(), flags=re.MULTILINE
                    ).strip()
                    parsed_obj: Any = json.loads(cleaned)
                    raw_items = (
                        parsed_obj.get("holidays")
                        if isinstance(parsed_obj, dict)
                        else parsed_obj
                    )
                    if not isinstance(raw_items, list):
                        raise RuntimeError("Gemini returned an unexpected JSON structure.")
                    return _normalize_extracted_holidays(raw_items, year)
                except httpx.HTTPStatusError as exc:
                    last_error = f"Gemini Vision returned HTTP {exc.response.status_code}."
                    logger.warning("Gemini holiday extraction failed on %s: %s", model_name, exc)
                    if model_name == models_to_try[-1]:
                        raise RuntimeError(last_error) from exc
                    break
                except Exception as exc:
                    last_error = str(exc) or last_error
                    logger.warning("Gemini holiday extraction failed on %s: %s", model_name, exc)
                    if model_name == models_to_try[-1]:
                        raise RuntimeError(last_error) from exc
                    break

    raise RuntimeError(last_error)
