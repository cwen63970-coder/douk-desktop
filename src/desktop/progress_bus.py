from __future__ import annotations

import asyncio
from typing import Any

from ..record import BaseLogger

__all__ = ["EventBus", "UiLogger"]


class EventBus:
    """In-process pub/sub used to push job events to WebSocket clients.

    ``publish`` may be called from any thread: events come from the job loop,
    from worker threads (``asyncio.to_thread`` during engine reload) and from
    sync UI loggers. Each subscriber queue is bound to the loop that created it
    so cross-thread publishes hop back via ``call_soon_threadsafe``.
    """

    def __init__(self) -> None:
        self._subscribers: dict[asyncio.Queue, asyncio.AbstractEventLoop | None] = {}

    def subscribe(self) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(maxsize=500)
        try:
            loop: asyncio.AbstractEventLoop | None = asyncio.get_running_loop()
        except RuntimeError:
            # Subscribed outside any loop (sync tests): no loop to hop back to,
            # so publish() delivers directly.
            loop = None
        self._subscribers[queue] = loop
        return queue

    def unsubscribe(self, queue: asyncio.Queue) -> None:
        self._subscribers.pop(queue, None)

    @staticmethod
    def _put(queue: asyncio.Queue, event: dict[str, Any]) -> None:
        try:
            queue.put_nowait(event)
        except asyncio.QueueFull:
            pass

    def publish(self, event: dict[str, Any]) -> None:
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        for queue, loop in list(self._subscribers.items()):
            if loop is None or loop is running:
                self._put(queue, event)
                continue
            try:
                loop.call_soon_threadsafe(self._put, queue, event)
            except RuntimeError:
                # The subscriber's loop is closed; the event has nowhere to go.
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
