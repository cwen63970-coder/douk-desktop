from __future__ import annotations

import asyncio
from typing import Any

from ..record import BaseLogger

__all__ = ["EventBus", "UiLogger"]


class EventBus:
    """In-process pub/sub used to push job events to WebSocket clients."""

    def __init__(self) -> None:
        self._subscribers: set[asyncio.Queue] = set()

    def subscribe(self) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(maxsize=500)
        self._subscribers.add(queue)
        return queue

    def unsubscribe(self, queue: asyncio.Queue) -> None:
        self._subscribers.discard(queue)

    def publish(self, event: dict[str, Any]) -> None:
        for queue in list(self._subscribers):
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                pass


class UiLogger(BaseLogger):
    """BaseLogger subclass that forwards upstream log lines to the EventBus.

    Parameter() instantiates the logger class as ``logger(VOLUME, console)`` and
    calls ``run()``; this class keeps that signature and never writes log files.
    """

    bus: EventBus | None = None
    DEBUG = False

    def _emit(self, level: str, text: str, output: bool = True) -> None:
        if self.bus is not None:
            self.bus.publish(
                {
                    "type": "log",
                    "level": level,
                    "message": str(text),
                    "output": bool(output),
                }
            )

    def run(self, *args, **kwargs):
        return None

    def info(self, text: str, output=True, **kwargs):
        self._emit("info", text, output)

    def warning(self, text: str, output=True, **kwargs):
        self._emit("warning", text, output)

    def error(self, text: str, output=True, **kwargs):
        self._emit("error", text, output)

    def debug(self, text: str, **kwargs):
        return None

    def print(self, text: str, style=None, **kwargs) -> None:
        self._emit("info", text, True)
