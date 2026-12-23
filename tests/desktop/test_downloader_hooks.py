import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest

from src.downloader.download import Downloader


def _bare(hook=None) -> Downloader:
    d = Downloader.__new__(Downloader)
    d.event_hook = hook
    d.cancel_event = asyncio.Event()
    d.semaphore = asyncio.Semaphore(1)
    d.max_retry = 1
    return d


def test_emit_event_calls_hook_and_swallows_errors():
    seen = []
    d = _bare(seen.append)
    d._emit_event({"a": 1})
    assert seen == [{"a": 1}]

    def boom(event):
        raise RuntimeError("x")

    d.event_hook = boom
    d._emit_event({"a": 2})  # must not raise


def test_is_cancelled_reflects_event():
    d = _bare()
    assert d._is_cancelled() is False
    d.cancel_event.set()
    assert d._is_cancelled() is True


def test_request_file_raises_cancelled_when_flagged():
    async def scenario():
        d = _bare()
        d.cancel_event.set()
        with pytest.raises(asyncio.CancelledError):
            await d.request_file(
                "https://example.invalid/x", Path("t"), Path("a"), "show", "123", "jpeg",
                SimpleNamespace(), None,
            )

    asyncio.run(scenario())


def test_batch_processing_raises_cancelled_before_work():
    async def scenario():
        d = _bare()
        d.cancel_event.set()
        with pytest.raises(asyncio.CancelledError):
            await d.batch_processing([{}], Path("."))

    asyncio.run(scenario())


def test_downloader_chart_emits_fail_event():
    async def scenario():
        seen = []
        d = _bare(seen.append)

        async def fake_request(*args, **kwargs):
            return False

        d.request_file = fake_request

        class FakeProgress:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        task = ("url", Path("t"), Path("a"), "【视频】x", "id1", "mp4")
        await d.downloader_chart([task], SimpleNamespace(), FakeProgress())
        assert seen == [{
            "type": "file", "status": "fail", "id": "id1",
            "show": "【视频】x", "reason": "download_failed",
        }]

    asyncio.run(scenario())
