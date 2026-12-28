from __future__ import annotations

import asyncio
from collections import defaultdict
from typing import Any


class UserEventBus:
    """In-memory publish/subscribe bus for per-user SSE streams."""

    def __init__(self) -> None:
        self._subscribers: dict[int, set[asyncio.Queue[dict[str, Any]]]] = defaultdict(set)

    def subscribe(self, user_id: int) -> asyncio.Queue[dict[str, Any]]:
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=100)
        self._subscribers[user_id].add(queue)
        return queue

    def unsubscribe(self, user_id: int, queue: asyncio.Queue[dict[str, Any]]) -> None:
        queues = self._subscribers.get(user_id)
        if not queues:
            return
        queues.discard(queue)
        if not queues:
            self._subscribers.pop(user_id, None)

    def publish(self, user_id: int, event_type: str, data: dict[str, Any]) -> None:
        queues = list(self._subscribers.get(user_id, ()))
        if not queues:
            return
        message = {"event": event_type, "data": data}
        for queue in queues:
            if queue.full():
                try:
                    queue.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                queue.put_nowait(message)
            except asyncio.QueueFull:
                pass


event_bus = UserEventBus()
