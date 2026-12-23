import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest

from src.downloader.download import Downloader
from src.translation import _


class _FakeProgress:
    def __init__(self):
        self.added = []
        self.updated = []
        self.removed = []

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def add_task(self, description, total=None, completed=0):
        self.added.append((description, total, completed))
        return "task1"

    def update(self, task_id, advance=0):
        self.updated.append((task_id, advance))

    def remove_task(self, task_id):
        self.removed.append(task_id)


class _FakeLog:
    def info(self, *args, **kwargs):
        pass

    def warning(self, *args, **kwargs):
        pass

    def error(self, *args, **kwargs):
        pass


class _FakeRecorder:
    def __init__(self, downloaded: bool = False):
        self.downloaded = downloaded
        self.updated = []
        self.deleted = []

    async def has_id(self, id_: str) -> bool:
        return self.downloaded

    async def update_id(self, id_: str):
        self.updated.append(id_)

    async def delete_id(self, id_: str):
        self.deleted.append(id_)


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


def test_role_for_show_classifies_main_and_aux():
    assert Downloader._role_for_show("【视频】x") == "main"
    assert Downloader._role_for_show("【图集】x_1") == "main"
    assert Downloader._role_for_show("【实况】x") == "main"
    assert Downloader._role_for_show("【封面】x") == "aux"
    assert Downloader._role_for_show("【动图】x") == "aux"
    assert Downloader._role_for_show(f"【{_('音乐')}】x") == "aux"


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

        task = ("url", Path("t"), Path("a"), "【视频】x", "id1", "mp4")
        await d.downloader_chart([task], SimpleNamespace(), _FakeProgress())
        assert seen == [{
            "type": "file", "status": "fail", "id": "id1",
            "show": "【视频】x", "reason": "download_failed", "role": "main",
        }]

    asyncio.run(scenario())


def test_downloader_chart_emits_aux_role_for_cover_show():
    async def scenario():
        seen = []
        d = _bare(seen.append)

        async def fake_request(*args, **kwargs):
            return False

        d.request_file = fake_request

        task = ("url", Path("t"), Path("a"), "【封面】x", "id1", "jpeg")
        await d.downloader_chart([task], SimpleNamespace(), _FakeProgress())
        assert seen == [{
            "type": "file", "status": "fail", "id": "id1",
            "show": "【封面】x", "reason": "download_failed", "role": "aux",
        }]

    asyncio.run(scenario())


def test_downloader_chart_cancels_siblings_on_cancelled_error():
    async def scenario():
        d = _bare()
        started = asyncio.Event()
        sibling_cancelled = asyncio.Event()
        sibling_finished = False

        async def fake_request(url, *args, **kwargs):
            nonlocal sibling_finished
            if url == "boom":
                await started.wait()
                raise asyncio.CancelledError
            started.set()
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                sibling_cancelled.set()
                raise
            sibling_finished = True
            return True

        d.request_file = fake_request
        tasks = [
            ("boom", Path("t1"), Path("a1"), "【视频】x", "id1", "mp4"),
            ("slow", Path("t2"), Path("a2"), "【视频】y", "id2", "mp4"),
        ]
        with pytest.raises(asyncio.CancelledError):
            await d.downloader_chart(tasks, SimpleNamespace(), _FakeProgress())
        assert sibling_cancelled.is_set()
        assert sibling_finished is False

    asyncio.run(scenario())


def test_request_file_size_limit_emits_skip_event(tmp_path):
    async def scenario():
        seen = []
        d = _bare(seen.append)
        d.log = _FakeLog()
        d.headers = {}
        d.max_size = 10

        class FakeResponse:
            status_code = 200
            headers = {
                "Content-Type": "video/mp4",
                "Content-Length": "100",
            }
            url = "https://example.invalid/v"

            def raise_for_status(self):
                pass

        class FakeClient:
            async def request(self, method, url, headers=None, stream=False):
                return FakeResponse()

        d.client = FakeClient()
        ok = await d.request_file(
            "https://example.invalid/v",
            tmp_path / "missing.mp4",
            tmp_path / "actual.mp4",
            "【视频】x",
            "id1",
            "mp4",
            SimpleNamespace(),
            None,
        )
        assert ok is True
        assert seen == [{
            "type": "file", "status": "skip", "id": "id1",
            "show": "【视频】x", "reason": "size_limit", "role": "main",
        }]

    asyncio.run(scenario())


def test_download_file_success_emits_ok_event(tmp_path):
    async def scenario():
        seen = []
        d = _bare(seen.append)
        d.log = _FakeLog()
        d.recorder = _FakeRecorder()
        d.truncate = 20
        d.chunk = 3
        cache = tmp_path / "cache.mp4"
        actual = tmp_path / "actual.mp4"
        progress = _FakeProgress()
        count = SimpleNamespace(
            downloaded_image=set(),
            downloaded_video=set(),
            downloaded_live=set(),
        )

        class FakeResponse:
            async def aiter_content(self, chunk):
                yield b"ab"
                yield b"cd"

        ok = await d.download_file(
            cache, actual, "【视频】x", "id1", FakeResponse(), 4, 0, count, progress
        )
        assert ok is True
        assert actual.read_bytes() == b"abcd"
        assert d.recorder.updated == ["id1"]
        assert count.downloaded_video == {"id1"}
        assert progress.removed == ["task1"]
        assert seen == [{
            "type": "file", "status": "ok", "id": "id1",
            "show": "【视频】x", "path": str(actual.resolve()), "size": 4,
            "role": "main",
        }]

    asyncio.run(scenario())


def test_download_file_cancellation_mid_stream_raises_and_emits_nothing(tmp_path):
    async def scenario():
        seen = []
        d = _bare(seen.append)
        d.log = _FakeLog()
        d.recorder = _FakeRecorder()
        d.truncate = 20
        d.chunk = 3
        cache = tmp_path / "cache.mp4"
        actual = tmp_path / "actual.mp4"
        progress = _FakeProgress()
        count = SimpleNamespace(
            downloaded_image=set(),
            downloaded_video=set(),
            downloaded_live=set(),
        )

        class FakeResponse:
            async def aiter_content(self, chunk):
                yield b"ab"
                d.cancel_event.set()
                yield b"cd"

        with pytest.raises(asyncio.CancelledError):
            await d.download_file(
                cache, actual, "【视频】x", "id1", FakeResponse(), 4, 0, count, progress
            )
        assert progress.removed == ["task1"]
        assert seen == []
        assert d.recorder.updated == []
        assert not actual.exists()

    asyncio.run(scenario())


def test_download_image_empty_downloads_emits_no_url():
    async def scenario():
        seen = []
        d = _bare(seen.append)
        d.log = _FakeLog()
        d.recorder = _FakeRecorder()
        tasks = []
        skipped = set()
        await d.download_image(
            tasks, "n", "id1", {"downloads": []}, skipped,
            Path("t"), Path("a"), type_="图集",
        )
        assert tasks == []
        assert seen == [{
            "type": "file", "status": "fail", "id": "id1",
            "show": "【图集】n", "reason": "no_url", "role": "main",
        }]

    asyncio.run(scenario())


def test_download_image_existing_file_emits_skip_exists(tmp_path):
    async def scenario():
        seen = []
        d = _bare(seen.append)
        d.log = _FakeLog()
        d.recorder = _FakeRecorder()
        actual_root = tmp_path / "n"
        actual_root.with_name("n_1.jpeg").write_bytes(b"x")
        tasks = []
        skipped = set()
        await d.download_image(
            tasks, "n", "id1", {"downloads": ["https://example.invalid/1"]},
            skipped, tmp_path / "tmp", actual_root, suffix="jpeg", type_="图集",
        )
        assert tasks == []
        assert skipped == {"id1"}
        assert seen == [{
            "type": "file", "status": "skip", "id": "id1",
            "show": "【图集】n", "reason": "exists", "role": "main",
        }]

    asyncio.run(scenario())


def test_download_video_skip_emits_recorded_or_exists(tmp_path):
    async def scenario():
        seen = []
        d = _bare(seen.append)
        d.log = _FakeLog()
        d.recorder = _FakeRecorder(downloaded=True)
        tasks = []
        skipped = set()
        await d.download_video(
            tasks, "n", "id1", {"downloads": ["https://example.invalid/1"]},
            skipped, tmp_path / "tmp", tmp_path / "n", suffix="mp4", type_="视频",
        )
        assert tasks == []
        assert skipped == {"id1"}
        assert seen == [{
            "type": "file", "status": "skip", "id": "id1",
            "show": "【视频】n", "reason": "recorded_or_exists", "role": "main",
        }]

    asyncio.run(scenario())


def test_download_music_existing_file_emits_skip_event(tmp_path):
    seen = []
    d = _bare(seen.append)
    d.music = True
    actual_root = tmp_path / "song"
    actual_root.with_name("song.mp3").write_bytes(b"x")
    tasks = []
    d.download_music(
        tasks,
        "song",
        "m1",
        {"music_url": "https://example.invalid/a"},
        tmp_path / "tmp",
        actual_root,
    )
    expected_show = _("【{type}】{name}").format(type=_("音乐"), name="song")
    assert tasks == []
    assert expected_show.startswith(f"【{_('音乐')}】")
    assert seen == [{
        "type": "file",
        "status": "skip",
        "id": "m1",
        "show": expected_show,
        "reason": "exists",
        "role": "aux",
    }]
    assert set(seen[0]) == {"type", "status", "id", "show", "reason", "role"}


def test_download_music_appends_task_when_missing(tmp_path):
    seen = []
    d = _bare(seen.append)
    d.music = True
    tasks = []
    temp_root = tmp_path / "tmp"
    actual_root = tmp_path / "out" / "song"
    d.download_music(
        tasks,
        "song",
        "m1",
        {"music_url": "https://example.invalid/a"},
        temp_root,
        actual_root,
    )
    expected_show = _("【{type}】{name}").format(type=_("音乐"), name="song")
    assert tasks == [(
        "https://example.invalid/a",
        temp_root.with_name("song.mp3"),
        actual_root.with_name("song.mp3"),
        expected_show,
        "m1",
        "mp3",
    )]
    assert seen == []


def test_download_music_disabled_appends_nothing(tmp_path):
    seen = []
    d = _bare(seen.append)
    d.music = False
    tasks = []
    d.download_music(
        tasks,
        "song",
        "m1",
        {"music_url": "https://example.invalid/a"},
        tmp_path / "tmp",
        tmp_path / "out" / "song",
    )
    assert tasks == []
    assert seen == []
