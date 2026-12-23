import asyncio

import pytest

from src.desktop.job_manager import JobManager
from src.desktop.job_store import JobStore
from src.desktop.progress_bus import EventBus
from src.desktop.settings_bridge import SettingsBridge


class FakeLinkService:
    def __init__(self, parsed):
        self.parsed = parsed
        self.calls = []

    async def parse(self, text, platform="auto"):
        self.calls.append((text, platform))
        return dict(self.parsed)


class FakeEngine:
    def __init__(self, script):
        self.script = script
        self.started = False
        self.executed = []

    async def start(self):
        self.started = True

    async def stop(self):
        pass

    async def execute(self, job, hooks):
        self.executed.append(job["id"])
        plan = self.script(job, len(self.executed))
        if plan.get("items") is not None:
            hooks.on_items(plan["items"])
        for event in plan.get("events", []):
            hooks.on_file_event(event)
        if plan.get("wait_cancel"):
            await hooks.cancel_event.wait()
            raise asyncio.CancelledError
        if plan.get("gate") is not None:
            await plan["gate"].wait()
        return list(plan.get("items") or [])


async def _wait_status(store, job_id, statuses, timeout=3.0):
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while loop.time() < deadline:
        job = store.get_job(job_id)
        if job and job["status"] in statuses:
            return job
        await asyncio.sleep(0.02)
    raise AssertionError(f"job {job_id} did not reach {statuses}: {store.get_job(job_id)}")


def _setup(tmp_path):
    store = JobStore(tmp_path / "jobs.db")
    bus = EventBus()
    bridge = SettingsBridge(tmp_path)
    return store, bus, bridge


def test_job_completes_and_indexes_work(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        media = tmp_path / "a.jpg"
        media.write_bytes(b"x" * 10)
        items = [{"id": "1", "desc": "婚纱", "type": "图集", "nickname": "Tsuki", "uid": "9", "create_time": "2026-07-10 01:52:01"}]
        events = [{"type": "file", "status": "ok", "id": "1", "path": str(media), "size": 10}]
        engine = FakeEngine(lambda job, n: {"items": items, "events": events})
        jobs = JobManager(store, bridge, bus, engine, FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["1"]}))
        await jobs.start()
        try:
            job = await jobs.submit_link("https://www.douyin.com/video/1")
            await _wait_status(store, job["id"], {"completed"})
            done = store.get_job(job["id"], with_items=True)
            assert done["success"] == 1 and done["total"] == 1 and done["failed"] == 0
            assert done["items"][0]["status"] == "done"
            work = store.get_work("1")
            assert work["title"] == "婚纱" and work["file_path"] == str(media)
        finally:
            await jobs.stop()
            store.close()

    asyncio.run(scenario())


def test_publishes_lifecycle_events(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        queue = bus.subscribe()
        media = tmp_path / "a.jpg"
        media.write_bytes(b"x")
        items = [{"id": "1", "desc": "作品", "type": "图集"}]
        events = [{"type": "file", "status": "ok", "id": "1", "path": str(media), "size": 1, "role": "main"}]
        engine = FakeEngine(lambda job, n: {"items": items, "events": events})
        jobs = JobManager(store, bridge, bus, engine, FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["1"]}))
        await jobs.start()
        try:
            job = await jobs.submit_link("link")
            await _wait_status(store, job["id"], {"completed"})
            await jobs.stop()
        finally:
            store.close()
        seen = []
        while not queue.empty():
            seen.append(queue.get_nowait())
        types = [e["type"] for e in seen]
        assert "job.items" in types and "job.item" in types
        assert types.count("stats.updated") >= 2
        updates = [e["job"]["status"] for e in seen if e["type"] == "job.updated"]
        assert updates[0] == "queued" and updates[-1] == "completed"
        item_event = next(e for e in seen if e["type"] == "job.item")
        assert item_event["job_id"] == job["id"]
        assert item_event["item"]["aweme_id"] == "1"
        assert item_event["item"]["status"] == "done"
        assert item_event["item"]["title"] == "作品"
        items_event = next(e for e in seen if e["type"] == "job.items")
        assert [i["aweme_id"] for i in items_event["items"]] == ["1"]

    asyncio.run(scenario())


def test_partial_then_retry_succeeds(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        media1 = tmp_path / "1.jpg"
        media1.write_bytes(b"1")
        items = [
            {"id": "1", "desc": "作品1", "type": "图集"},
            {"id": "2", "desc": "作品2", "type": "图集"},
        ]

        def script(job, n):
            if n == 1:
                return {"items": items, "events": [
                    {"type": "file", "status": "ok", "id": "1", "path": str(media1), "size": 1},
                    {"type": "file", "status": "fail", "id": "2", "reason": "download_failed"},
                ]}
            return {"items": items, "events": [
                {"type": "file", "status": "ok", "id": "1", "path": str(media1), "size": 1},
                {"type": "file", "status": "ok", "id": "2", "path": str(media1), "size": 1},
            ]}

        engine = FakeEngine(script)
        jobs = JobManager(store, bridge, bus, engine, FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["1", "2"]}))
        await jobs.start()
        try:
            job = await jobs.submit_link("link")
            await _wait_status(store, job["id"], {"partial"})
            partial = store.get_job(job["id"], with_items=True)
            assert partial["success"] == 1 and partial["failed"] == 1
            assert partial["items"][1]["status"] == "failed"
            assert store.stats_today()["needs_attention"] == 1
            await jobs.retry_job(job["id"])
            await _wait_status(store, job["id"], {"completed"})
            done = store.get_job(job["id"], with_items=True)
            assert done["success"] == 2 and done["failed"] == 0
            assert store.stats_today()["needs_attention"] == 0
        finally:
            await jobs.stop()
            store.close()

    asyncio.run(scenario())


def test_cancel_running_job(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        engine = FakeEngine(lambda job, n: {"items": [{"id": "1", "desc": "x", "type": "视频"}], "wait_cancel": True})
        jobs = JobManager(store, bridge, bus, engine, FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["1"]}))
        await jobs.start()
        try:
            job = await jobs.submit_link("link")
            await _wait_status(store, job["id"], {"running"})
            await jobs.cancel_job(job["id"])
            await _wait_status(store, job["id"], {"cancelled"})
        finally:
            await jobs.stop()
            store.close()

    asyncio.run(scenario())


def test_cancel_queued_job(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        gate = asyncio.Event()
        media = tmp_path / "1.mp4"
        media.write_bytes(b"v")

        def script(job, n):
            if job["id"] == engine.executed[0]:
                return {
                    "items": [{"id": "1", "desc": "x", "type": "视频"}],
                    "events": [{"type": "file", "status": "ok", "id": "1", "path": str(media), "size": 1}],
                    "gate": gate,
                }
            return {"items": []}

        engine = FakeEngine(script)
        jobs = JobManager(store, bridge, bus, engine, FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["1"]}))
        await jobs.start()
        try:
            first = await jobs.submit_link("link1")
            second = await jobs.submit_link("link2")
            await _wait_status(store, first["id"], {"running"})
            await jobs.cancel_job(second["id"])
            assert store.get_job(second["id"])["status"] == "cancelled"
            gate.set()
            await _wait_status(store, first["id"], {"completed"})
            assert engine.executed == [first["id"]]
        finally:
            await jobs.stop()
            store.close()

    asyncio.run(scenario())


def test_aux_events_ignored_for_normal_jobs(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        cover = tmp_path / "cover.jpg"
        cover.write_bytes(b"c")
        media = tmp_path / "v.mp4"
        media.write_bytes(b"video")
        items = [{"id": "1", "desc": "视频", "type": "视频", "nickname": "作者", "uid": "7", "create_time": "2026-07-10 00:00:00"}]
        events = [
            {"type": "file", "status": "fail", "id": "1", "reason": "download_failed", "role": "aux"},
            {"type": "file", "status": "ok", "id": "1", "path": str(cover), "size": 1, "role": "aux"},
            {"type": "file", "status": "ok", "id": "1", "path": str(media), "size": 5, "role": "main"},
        ]
        engine = FakeEngine(lambda job, n: {"items": items, "events": events})
        jobs = JobManager(store, bridge, bus, engine, FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["1"]}))
        await jobs.start()
        try:
            job = await jobs.submit_link("https://www.douyin.com/video/1")
            await _wait_status(store, job["id"], {"completed"})
            done = store.get_job(job["id"], with_items=True)
            assert done["success"] == 1 and done["failed"] == 0 and done["skipped"] == 0
            assert done["items"][0]["status"] == "done"
            assert done["items"][0]["file_path"] == str(media)
            work = store.get_work("1")
            assert work["file_path"] == str(media)
            assert work["file_format"] == "mp4" and work["file_size"] == 5
            assert work["title"] == "视频" and work["author"] == "作者" and work["author_id"] == "7"
        finally:
            await jobs.stop()
            store.close()

    asyncio.run(scenario())


def test_collect_music_accepts_aux_events(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        song = tmp_path / "song.mp3"
        song.write_bytes(b"mp3")
        items = [{"id": "m1", "title": "song", "type": "音乐"}]
        events = [{"type": "file", "status": "ok", "id": "m1", "path": str(song), "size": 3, "role": "aux"}]
        captured = []

        def script(job, n):
            captured.append(job)
            return {"items": items, "events": events}

        links = FakeLinkService({"platform": "douyin", "kind": "detail", "ids": []})
        engine = FakeEngine(script)
        jobs = JobManager(store, bridge, bus, engine, links)
        await jobs.start()
        try:
            job = await jobs.submit_job("collect_music", "douyin", "favorites:music", {}, {})
            assert links.calls == []
            await _wait_status(store, job["id"], {"completed"})
            done = store.get_job(job["id"], with_items=True)
            assert done["kind"] == "collect_music"
            assert done["success"] == 1 and done["failed"] == 0 and done["total"] == 1
            assert done["items"][0]["status"] == "done"
            assert done["items"][0]["file_path"] == str(song)
            work = store.get_work("m1")
            assert work["title"] == "song" and work["file_format"] == "mp3"
            payload = captured[0]
            assert payload["id"] == job["id"]
            assert payload["kind"] == "collect_music" and payload["platform"] == "douyin"
            assert payload["options"] == {}
        finally:
            await jobs.stop()
            store.close()

    asyncio.run(scenario())


def test_stop_while_running_cancels_job_and_returns(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        gate = asyncio.Event()
        engine = FakeEngine(lambda job, n: {"items": [{"id": "1", "desc": "x", "type": "视频"}], "gate": gate})
        jobs = JobManager(store, bridge, bus, engine, FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["1"]}))
        await jobs.start()
        try:
            job = await jobs.submit_link("link")
            await _wait_status(store, job["id"], {"running"})
            await asyncio.wait_for(jobs.stop(), 2.0)
            assert store.get_job(job["id"])["status"] == "cancelled"
            assert jobs.current_job_id is None and jobs.is_busy() is False
        finally:
            store.close()

    asyncio.run(scenario())


def test_engine_error_marks_job_failed(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)

        def script(job, n):
            raise RuntimeError("parse boom")

        engine = FakeEngine(script)
        jobs = JobManager(store, bridge, bus, engine, FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["1"]}))
        await jobs.start()
        try:
            job = await jobs.submit_link("link")
            await _wait_status(store, job["id"], {"failed"})
            failed = store.get_job(job["id"])
            assert failed["error"] == "parse boom"
            assert jobs.is_busy() is False
        finally:
            await jobs.stop()
            store.close()

    asyncio.run(scenario())


def test_failed_linked_items_are_marked_unprocessed(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        items = [
            {"id": "1", "desc": "作品1", "type": "图集"},
            {"id": "2", "desc": "作品2", "type": "图集"},
        ]

        def script(job, n):
            # Item 2 never produces any file event (e.g. extraction stopped early).
            return {"items": items, "events": [{"type": "file", "status": "ok", "id": "1", "path": str(tmp_path / "1.jpg"), "size": 0}]}

        engine = FakeEngine(script)
        jobs = JobManager(store, bridge, bus, engine, FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["1", "2"]}))
        await jobs.start()
        try:
            job = await jobs.submit_link("link")
            await _wait_status(store, job["id"], {"partial"})
            partial = store.get_job(job["id"], with_items=True)
            assert partial["success"] == 1 and partial["failed"] == 1
            assert partial["items"][1]["status"] == "failed"
            assert partial["items"][1]["reason"] == "未处理"
        finally:
            await jobs.stop()
            store.close()

    asyncio.run(scenario())


def test_retry_favorites_job_uses_stored_payload(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        song = tmp_path / "song.mp3"
        song.write_bytes(b"mp3")
        items = [{"id": "m1", "title": "song", "type": "音乐"}]
        captured = []

        def script(job, n):
            captured.append(job)
            status = "fail" if n == 1 else "ok"
            return {"items": items, "events": [{"type": "file", "status": status, "id": "m1", "reason": "download_failed", "path": str(song), "size": 3, "role": "aux"}]}

        links = FakeLinkService({"platform": "douyin", "kind": "detail", "ids": []})
        engine = FakeEngine(script)
        jobs = JobManager(store, bridge, bus, engine, links)
        await jobs.start()
        try:
            job = await jobs.submit_job("collect_music", "douyin", "favorites:music", {}, {})
            await _wait_status(store, job["id"], {"failed"})
            await jobs.retry_job(job["id"])
            await _wait_status(store, job["id"], {"completed"})
            done = store.get_job(job["id"], with_items=True)
            assert done["success"] == 1 and done["failed"] == 0
            assert [j["kind"] for j in captured] == ["collect_music", "collect_music"]
            assert links.calls == []
        finally:
            await jobs.stop()
            store.close()

    asyncio.run(scenario())


def test_retry_keeps_done_items_and_saved_count(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        paths = {}
        for i in ("1", "2", "3"):
            path = tmp_path / f"{i}.jpg"
            path.write_bytes(i.encode())
            paths[i] = path
        items = [
            {"id": "1", "desc": "作品1", "type": "图集"},
            {"id": "2", "desc": "作品2", "type": "图集"},
            {"id": "3", "desc": "作品3", "type": "图集"},
        ]

        def script(job, n):
            if n == 1:
                return {"items": items, "events": [
                    {"type": "file", "status": "ok", "id": "1", "path": str(paths["1"]), "size": 1, "role": "main"},
                    {"type": "file", "status": "ok", "id": "2", "path": str(paths["2"]), "size": 1, "role": "main"},
                    {"type": "file", "status": "fail", "id": "3", "reason": "download_failed", "role": "main"},
                ]}
            return {"items": items, "events": [
                {"type": "file", "status": "skip", "id": "1", "reason": "recorded_or_exists", "role": "main"},
                {"type": "file", "status": "skip", "id": "2", "reason": "recorded_or_exists", "role": "main"},
                {"type": "file", "status": "ok", "id": "3", "path": str(paths["3"]), "size": 1, "role": "main"},
            ]}

        engine = FakeEngine(script)
        jobs = JobManager(store, bridge, bus, engine, FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["1", "2", "3"]}))
        await jobs.start()
        try:
            job = await jobs.submit_link("link")
            await _wait_status(store, job["id"], {"partial"})
            partial = store.get_job(job["id"], with_items=True)
            assert partial["success"] == 2 and partial["failed"] == 1
            assert store.stats_today()["saved"] == 2
            await jobs.retry_job(job["id"])
            await _wait_status(store, job["id"], {"completed"})
            done = store.get_job(job["id"], with_items=True)
            assert done["success"] == 3 and done["failed"] == 0 and done["skipped"] == 0
            by_id = {item["aweme_id"]: item for item in done["items"]}
            for aweme_id in ("1", "2", "3"):
                assert by_id[aweme_id]["status"] == "done"
                assert by_id[aweme_id]["file_path"] == str(paths[aweme_id])
            assert store.stats_today()["saved"] == 3
            assert store.stats_today()["needs_attention"] == 0
        finally:
            await jobs.stop()
            store.close()

    asyncio.run(scenario())


def test_retry_keeps_done_items_missing_from_rerun(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        p1 = tmp_path / "1.jpg"
        p2 = tmp_path / "2.jpg"
        p1.write_bytes(b"1")
        p2.write_bytes(b"2")
        first = {"id": "1", "desc": "作品1", "type": "图集"}
        second = {"id": "2", "desc": "作品2", "type": "图集"}

        def script(job, n):
            if n == 1:
                return {"items": [first, second], "events": [
                    {"type": "file", "status": "ok", "id": "1", "path": str(p1), "size": 1, "role": "main"},
                    {"type": "file", "status": "fail", "id": "2", "reason": "download_failed", "role": "main"},
                ]}
            # The rerun no longer lists item 1 (e.g. it left the favorites list).
            return {"items": [second], "events": [
                {"type": "file", "status": "ok", "id": "2", "path": str(p2), "size": 1, "role": "main"},
            ]}

        engine = FakeEngine(script)
        jobs = JobManager(store, bridge, bus, engine, FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["1", "2"]}))
        await jobs.start()
        try:
            job = await jobs.submit_link("link")
            await _wait_status(store, job["id"], {"partial"})
            await jobs.retry_job(job["id"])
            await _wait_status(store, job["id"], {"completed"})
            done = store.get_job(job["id"], with_items=True)
            assert done["success"] == 2 and done["failed"] == 0
            by_id = {item["aweme_id"]: item for item in done["items"]}
            assert by_id["1"]["status"] == "done" and by_id["1"]["file_path"] == str(p1)
            assert by_id["2"]["status"] == "done" and by_id["2"]["file_path"] == str(p2)
            assert store.stats_today()["saved"] == 2
        finally:
            await jobs.stop()
            store.close()

    asyncio.run(scenario())


def test_favorites_job_retry_after_restart_uses_persisted_payload(tmp_path):
    async def scenario():
        db_path = tmp_path / "jobs.db"
        bus = EventBus()
        bridge = SettingsBridge(tmp_path)
        song = tmp_path / "song.mp3"
        song.write_bytes(b"mp3")
        items = [{"id": "m1", "title": "song", "type": "音乐"}]

        store1 = JobStore(db_path)
        fail_engine = FakeEngine(lambda job, n: {"items": items, "events": [
            {"type": "file", "status": "fail", "id": "m1", "reason": "download_failed", "role": "aux"},
        ]})
        links1 = FakeLinkService({"platform": "douyin", "kind": "detail", "ids": []})
        jobs1 = JobManager(store1, bridge, bus, fail_engine, links1)
        await jobs1.start()
        try:
            job = await jobs1.submit_job("collect_music", "douyin", "favorites:music", {}, {})
            job_id = job["id"]
            await _wait_status(store1, job_id, {"failed"})
        finally:
            await jobs1.stop()
            store1.close()

        captured = []

        def ok_script(job, n):
            captured.append(job)
            return {"items": items, "events": [
                {"type": "file", "status": "ok", "id": "m1", "path": str(song), "size": 3, "role": "aux"},
            ]}

        store2 = JobStore(db_path)
        links2 = FakeLinkService({"platform": "douyin", "kind": "detail", "ids": []})
        jobs2 = JobManager(store2, bridge, bus, FakeEngine(ok_script), links2)
        await jobs2.start()
        try:
            retried = await jobs2.retry_job(job_id)
            assert retried["status"] == "queued"
            await _wait_status(store2, job_id, {"completed"})
            done = store2.get_job(job_id, with_items=True)
            assert done["success"] == 1 and done["failed"] == 0
            assert links2.calls == []
            assert captured[0]["id"] == job_id
            assert captured[0]["kind"] == "collect_music" and captured[0]["platform"] == "douyin"
        finally:
            await jobs2.stop()
            store2.close()

    asyncio.run(scenario())


def test_legacy_favorites_job_without_payload_raises_friendly_error(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        store.create_job("legacy1", "favorites:music", "collect_music", "douyin", {})
        store.update_job("legacy1", status="failed", error="sidecar interrupted", finished_at="2026-12-23T10:00:00")
        links = FakeLinkService({"platform": "douyin", "kind": "detail", "ids": []})
        jobs = JobManager(store, bridge, bus, FakeEngine(lambda job, n: {"items": []}), links)
        await jobs.start()
        try:
            with pytest.raises(ValueError, match="该收藏任务来自上次运行，无法自动重试，请到「收藏与喜欢」重新发起"):
                await jobs.retry_job("legacy1")
            assert links.calls == []
            legacy = store.get_job("legacy1")
            assert legacy["status"] == "failed" and legacy["error"] == "sidecar interrupted"
            assert jobs.is_busy() is False
        finally:
            await jobs.stop()
            store.close()

    asyncio.run(scenario())


def test_retry_link_job_without_payload_falls_back_to_link_service(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        store.create_job("legacy2", "https://www.douyin.com/video/1", "detail", "douyin", {})
        store.update_job("legacy2", status="failed", error="sidecar interrupted", finished_at="2026-12-23T10:00:00")
        media = tmp_path / "v.mp4"
        media.write_bytes(b"v")
        links = FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["1"]})
        engine = FakeEngine(lambda job, n: {"items": [{"id": "1", "desc": "v", "type": "视频"}], "events": [
            {"type": "file", "status": "ok", "id": "1", "path": str(media), "size": 1, "role": "main"},
        ]})
        jobs = JobManager(store, bridge, bus, engine, links)
        await jobs.start()
        try:
            await jobs.retry_job("legacy2")
            await _wait_status(store, "legacy2", {"completed"})
            assert links.calls == [("https://www.douyin.com/video/1", "douyin")]
            assert store.get_job("legacy2")["success"] == 1
        finally:
            await jobs.stop()
            store.close()

    asyncio.run(scenario())


def test_gallery_ok_events_coalesce_state_updates(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        queue = bus.subscribe()
        paths = []
        for i in range(3):
            path = tmp_path / f"g_{i}.jpg"
            path.write_bytes(b"x")
            paths.append(str(path))
        items = [{"id": "g1", "desc": "图集作品", "type": "图集", "nickname": "A", "uid": "1"}]
        events = [{"type": "file", "status": "ok", "id": "g1", "path": p, "size": 1, "role": "main"} for p in paths]
        engine = FakeEngine(lambda job, n: {"items": items, "events": events})
        jobs = JobManager(store, bridge, bus, engine, FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["g1"]}))
        await jobs.start()
        try:
            job = await jobs.submit_link("link")
            await _wait_status(store, job["id"], {"completed"})
            await jobs.stop()
            done = store.get_job(job["id"], with_items=True)
            work = store.get_work("g1")
        finally:
            store.close()
        seen = []
        while not queue.empty():
            seen.append(queue.get_nowait())
        item_events = [e for e in seen if e["type"] == "job.item"]
        assert len(item_events) == 1
        assert item_events[0]["item"]["aweme_id"] == "g1"
        assert item_events[0]["item"]["status"] == "done"
        assert item_events[0]["item"]["file_path"] == paths[0]
        # queued, parsing, running, one state-change update, completed
        updates = [e["job"] for e in seen if e["type"] == "job.updated"]
        assert [u["status"] for u in updates] == ["queued", "parsing", "running", "running", "completed"]
        assert [u["success"] for u in updates] == [0, 0, 0, 1, 1]
        # create, coalesced file event, terminal summary
        assert [e["type"] for e in seen].count("stats.updated") == 3
        assert done["success"] == 1 and done["total"] == 1
        assert done["items"][0]["file_path"] == paths[0]
        assert work["file_path"] == paths[0] and work["file_size"] == 1

    asyncio.run(scenario())


def test_all_items_failed_sets_generic_error(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        items = [{"id": "1", "desc": "作品1", "type": "图集"}]
        events = [{"type": "file", "status": "fail", "id": "1", "reason": "403", "role": "main"}]
        engine = FakeEngine(lambda job, n: {"items": items, "events": events})
        jobs = JobManager(store, bridge, bus, engine, FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["1"]}))
        await jobs.start()
        try:
            job = await jobs.submit_link("link")
            await _wait_status(store, job["id"], {"failed"})
            failed = store.get_job(job["id"], with_items=True)
            assert failed["failed"] == 1 and failed["success"] == 0
            assert failed["error"] == "全部作品处理失败"
            assert failed["items"][0]["status"] == "failed" and failed["items"][0]["reason"] == "403"
        finally:
            await jobs.stop()
            store.close()

    asyncio.run(scenario())


def test_is_busy_true_while_job_is_queued(tmp_path):
    async def scenario():
        store, bus, bridge = _setup(tmp_path)
        engine = FakeEngine(lambda job, n: {"items": []})
        jobs = JobManager(store, bridge, bus, engine, FakeLinkService({"platform": "douyin", "kind": "detail", "ids": ["1"]}))
        try:
            assert jobs.is_busy() is False
            # Worker not started yet: the job sits in the queue, not running.
            await jobs.submit_link("link")
            assert jobs.current_job_id is None
            assert jobs.is_busy() is True
        finally:
            store.close()

    asyncio.run(scenario())
