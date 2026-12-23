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


def test_event_bus_publish_from_worker_thread_wakes_waiter():
    async def scenario():
        loop = asyncio.get_running_loop()
        # Debug mode makes non-thread-safe loop calls (put_nowait waking a
        # waiter from another thread) raise RuntimeError.
        loop.set_debug(True)
        try:
            bus = EventBus()
            q = bus.subscribe()
            waiter = asyncio.create_task(q.get())
            await asyncio.sleep(0)  # let the waiter park on q.get()
            await asyncio.to_thread(bus.publish, {"type": "log", "message": "from thread"})
            assert await asyncio.wait_for(waiter, timeout=2) == {"type": "log", "message": "from thread"}
        finally:
            loop.set_debug(False)

    asyncio.run(scenario())


def test_event_bus_publish_after_subscriber_loop_closed_is_safe():
    bus = EventBus()

    async def scenario():
        return bus.subscribe()

    q = asyncio.run(scenario())
    bus.publish({"type": "x"})  # subscriber loop is closed: must not raise
    assert q.empty()
    bus.unsubscribe(q)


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
