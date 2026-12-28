from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Protocol

import httpx

from app.config import Settings

logger = logging.getLogger(__name__)

CLASSROOM_API_BASE = "https://classroom.googleapis.com/v1"


def parse_classroom_due_at(
    due_date: dict[str, int] | None,
    due_time: dict[str, int] | None,
) -> tuple[datetime | None, bool]:
    """Convert Google Classroom dueDate/dueTime (UTC) into a UTC datetime."""
    if not due_date:
        return None, False

    year = int(due_date["year"])
    month = int(due_date["month"])
    day = int(due_date["day"])

    if due_time is not None:
        hours = int(due_time.get("hours", 0))
        minutes = int(due_time.get("minutes", 0))
        seconds = int(due_time.get("seconds", 0))
        has_due_time = True
    else:
        hours = 23
        minutes = 59
        seconds = 0
        has_due_time = False

    return datetime(year, month, day, hours, minutes, seconds, tzinfo=timezone.utc), has_due_time


def parse_google_timestamp(raw: str | None) -> datetime | None:
    if not raw:
        return None
    normalized = raw.replace("Z", "+00:00")
    dt = datetime.fromisoformat(normalized)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def normalize_attachments(materials: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    if not materials:
        return []
    normalized: list[dict[str, Any]] = []
    for item in materials:
        if "driveFile" in item:
            outer = item["driveFile"] or {}
            df = outer.get("driveFile", outer) or {}
            normalized.append(
                {
                    "type": "drive_file",
                    "title": df.get("title") or "Google Drive file",
                    "url": df.get("alternateLink") or "",
                    "thumbnail_url": df.get("thumbnailUrl"),
                }
            )
        elif "youtubeVideo" in item:
            yt = item["youtubeVideo"] or {}
            normalized.append(
                {
                    "type": "youtube",
                    "title": yt.get("title") or "YouTube video",
                    "url": yt.get("alternateLink") or "",
                    "thumbnail_url": yt.get("thumbnailUrl"),
                }
            )
        elif "link" in item:
            link = item["link"] or {}
            normalized.append(
                {
                    "type": "link",
                    "title": link.get("title") or link.get("url") or "External link",
                    "url": link.get("url") or "",
                    "thumbnail_url": link.get("thumbnailUrl"),
                }
            )
        elif "form" in item:
            form = item["form"] or {}
            normalized.append(
                {
                    "type": "form",
                    "title": form.get("title") or "Google Form",
                    "url": form.get("formUrl") or "",
                    "thumbnail_url": form.get("thumbnailUrl"),
                }
            )
    return normalized


class ClassroomClient(Protocol):
    async def list_courses(self, access_token: str) -> list[dict[str, Any]]: ...

    async def list_coursework(self, access_token: str, course_id: str) -> list[dict[str, Any]]: ...

    async def list_my_submissions(
        self, access_token: str, course_id: str
    ) -> list[dict[str, Any]]: ...

    async def list_announcements(
        self, access_token: str, course_id: str
    ) -> list[dict[str, Any]]: ...

    async def list_materials(self, access_token: str, course_id: str) -> list[dict[str, Any]]: ...


class GoogleClassroomClient:
    """Real Google Classroom REST API v1 client."""

    async def _paginated_get(
        self,
        access_token: str,
        path: str,
        result_key: str,
        params: dict[str, str] | None = None,
        allow_forbidden: bool = False,
    ) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        page_token: str | None = None
        headers = {"Authorization": f"Bearer {access_token}"}

        async with httpx.AsyncClient(timeout=25.0) as client:
            while True:
                query = dict(params or {})
                query.setdefault("pageSize", "100")
                if page_token:
                    query["pageToken"] = page_token
                resp = await client.get(
                    f"{CLASSROOM_API_BASE}{path}",
                    headers=headers,
                    params=query,
                )
                if allow_forbidden and resp.status_code in {403, 404}:
                    logger.warning(
                        "Skipping Classroom resource %s due to HTTP %s",
                        path,
                        resp.status_code,
                    )
                    return []
                resp.raise_for_status()
                payload = resp.json()
                items.extend(payload.get(result_key, []))
                page_token = payload.get("nextPageToken")
                if not page_token:
                    break
        return items

    async def list_courses(self, access_token: str) -> list[dict[str, Any]]:
        return await self._paginated_get(
            access_token,
            "/courses",
            "courses",
            params={"courseStates": "ACTIVE"},
        )

    async def list_coursework(self, access_token: str, course_id: str) -> list[dict[str, Any]]:
        return await self._paginated_get(
            access_token,
            f"/courses/{course_id}/courseWork",
            "courseWork",
            params={"courseWorkStates": "PUBLISHED"},
            allow_forbidden=True,
        )

    async def list_my_submissions(
        self, access_token: str, course_id: str
    ) -> list[dict[str, Any]]:
        return await self._paginated_get(
            access_token,
            f"/courses/{course_id}/courseWork/-/studentSubmissions",
            "studentSubmissions",
            params={"userId": "me"},
            allow_forbidden=True,
        )

    async def list_announcements(self, access_token: str, course_id: str) -> list[dict[str, Any]]:
        return await self._paginated_get(
            access_token,
            f"/courses/{course_id}/announcements",
            "announcements",
            params={"announcementStates": "PUBLISHED"},
            allow_forbidden=True,
        )

    async def list_materials(self, access_token: str, course_id: str) -> list[dict[str, Any]]:
        return await self._paginated_get(
            access_token,
            f"/courses/{course_id}/courseWorkMaterials",
            "courseWorkMaterial",
            params={"courseWorkMaterialStates": "PUBLISHED"},
            allow_forbidden=True,
        )


class MockClassroomClient:
    """Deterministic Classroom client for tests and GOOGLE_ADAPTER=mock."""

    def __init__(self, now: datetime | None = None) -> None:
        self._now = now or datetime.now(timezone.utc)

    async def list_courses(self, access_token: str) -> list[dict[str, Any]]:
        return [
            {
                "id": "course-cs301",
                "name": "Distributed Systems",
                "section": "CS-301 · Fall",
                "room": "LH-204",
                "alternateLink": "https://classroom.google.com/c/mock-cs301",
                "courseState": "ACTIVE",
            },
            {
                "id": "course-ma204",
                "name": "Linear Algebra & Optimization",
                "section": "MA-204",
                "room": "AB-102",
                "alternateLink": "https://classroom.google.com/c/mock-ma204",
                "courseState": "ACTIVE",
            },
        ]

    async def list_coursework(self, access_token: str, course_id: str) -> list[dict[str, Any]]:
        due_soon = self._now + timedelta(hours=18)
        due_later = self._now + timedelta(days=4)
        if course_id == "course-cs301":
            return [
                {
                    "id": "cw-raft-lab",
                    "title": "Lab 3: Raft Leader Election",
                    "description": "Implement RequestVote RPC and log replication tests.",
                    "workType": "ASSIGNMENT",
                    "maxPoints": 100,
                    "alternateLink": "https://classroom.google.com/c/mock-cs301/a/cw-raft-lab",
                    "dueDate": {
                        "year": due_soon.year,
                        "month": due_soon.month,
                        "day": due_soon.day,
                    },
                    "dueTime": {
                        "hours": due_soon.hour,
                        "minutes": due_soon.minute,
                        "seconds": 0,
                    },
                    "materials": [
                        {
                            "link": {
                                "title": "Raft Specification PDF",
                                "url": "https://raft.github.io/raft.pdf",
                            }
                        }
                    ],
                    "creationTime": (self._now - timedelta(days=2)).isoformat(),
                    "updateTime": (self._now - timedelta(hours=3)).isoformat(),
                }
            ]
        return [
            {
                "id": "cw-svd-pset",
                "title": "Problem Set 4: Singular Value Decomposition",
                "description": "Submit PDF solutions for Problems 1 through 5.",
                "workType": "ASSIGNMENT",
                "maxPoints": 50,
                "alternateLink": "https://classroom.google.com/c/mock-ma204/a/cw-svd-pset",
                "dueDate": {
                    "year": due_later.year,
                    "month": due_later.month,
                    "day": due_later.day,
                },
                "dueTime": {
                    "hours": due_later.hour,
                    "minutes": due_later.minute,
                    "seconds": 0,
                },
                "materials": [],
                "creationTime": (self._now - timedelta(days=1)).isoformat(),
                "updateTime": (self._now - timedelta(hours=5)).isoformat(),
            }
        ]

    async def list_my_submissions(
        self, access_token: str, course_id: str
    ) -> list[dict[str, Any]]:
        if course_id == "course-cs301":
            return [{"courseWorkId": "cw-raft-lab", "state": "CREATED", "late": False}]
        return [{"courseWorkId": "cw-svd-pset", "state": "TURNED_IN", "late": False}]

    async def list_announcements(self, access_token: str, course_id: str) -> list[dict[str, Any]]:
        if course_id == "course-cs301":
            return [
                {
                    "id": "ann-cs301-1",
                    "text": "Office hours moved to Thursday 4:00 PM in Room 312.",
                    "alternateLink": "https://classroom.google.com/c/mock-cs301/p/ann-1",
                    "materials": [],
                    "creationTime": (self._now - timedelta(hours=6)).isoformat(),
                    "updateTime": (self._now - timedelta(hours=6)).isoformat(),
                }
            ]
        return []

    async def list_materials(self, access_token: str, course_id: str) -> list[dict[str, Any]]:
        if course_id == "course-ma204":
            return [
                {
                    "id": "mat-ma204-1",
                    "title": "Week 6 Lecture Slides: SVD & PCA",
                    "description": "Annotated slides from Wednesday's lecture.",
                    "alternateLink": "https://classroom.google.com/c/mock-ma204/m/mat-1",
                    "materials": [
                        {
                            "driveFile": {
                                "driveFile": {
                                    "id": "drive-123",
                                    "title": "Week6_SVD_Slides.pdf",
                                    "alternateLink": "https://drive.google.com/file/d/drive-123/view",
                                }
                            }
                        }
                    ],
                    "creationTime": (self._now - timedelta(days=1)).isoformat(),
                    "updateTime": (self._now - timedelta(days=1)).isoformat(),
                }
            ]
        return []


def get_classroom_client(settings: Settings) -> ClassroomClient:
    if settings.google_adapter == "mock":
        return MockClassroomClient()
    return GoogleClassroomClient()
