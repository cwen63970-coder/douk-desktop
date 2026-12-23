import asyncio
from src.desktop.progress_bus import EventBus, UiLogger


def test_event_bus_publish_and_unsubscribe():
    async def scenario():
        bus = EventBus()
        q = bus.subscribe()
        bus.publish({"type": "x", "v": 1})
        assert await q.get() == {"type": "x", "v": 1}
        bus.unsubscribe(q)
        bus.publish({"type": "y"})
        assert q.empty()

    asyncio.run(scenario())


def test_ui_logger_emits_events_and_writes_no_file(tmp_path):
    async def scenario():
        bus = EventBus()
        q = bus.subscribe()
        UiLogger.bus = bus
        try:
            logger = UiLogger(tmp_path, None)
            logger.run()
            logger.info("hi")
            logger.warning("careful", output=False)
            logger.error("boom")
            logger.debug("dbg")
            logger.print("plain")
            events = [q.get_nowait() for _ in range(q.qsize())]
        finally:
            UiLogger.bus = None
        assert [e["level"] for e in events] == ["info", "warning", "error", "info"]
        assert events[0] == {"type": "log", "level": "info", "message": "hi", "output": True}
        assert events[1]["output"] is False
        assert events[3] == {"type": "log", "level": "info", "message": "plain", "output": True}
        assert list(tmp_path.iterdir()) == []

    asyncio.run(scenario())
