import sqlite3
from pathlib import Path

import pytest

from src.desktop.job_store import JobStore


def _store(tmp_path: Path) -> JobStore:
    return JobStore(tmp_path / "desktop" / "jobs.db")


def test_job_lifecycle_and_items(tmp_path):
    store = _store(tmp_path)
    job = store.create_job("job1", "https://www.douyin.com/video/1", "detail", "douyin", {"quality": "original"})
    assert job["status"] == "queued" and job["options"]["quality"] == "original"
    store.add_items("job1", [{"aweme_id": "1", "title": "t1", "type": "视频"}])
    store.update_job("job1", status="running", started_at="2026-12-23T10:00:00")
    store.update_item("job1", "1", status="done", file_path="/tmp/a.mp4")
    job = store.get_job("job1", with_items=True)
    assert job["status"] == "running" and job["total"] == 1
    assert job["items"][0]["status"] == "done"
    assert job["items"][0]["file_path"] == "/tmp/a.mp4"
    assert [j["id"] for j in store.list_jobs()] == ["job1"]
    store.close()


def test_retry_reset_and_mark_interrupted(tmp_path):
    store = _store(tmp_path)
    store.create_job("job1", "x", "detail", "douyin", {})
    store.add_items("job1", [{"aweme_id": "1", "title": "t1", "type": "视频"}])
    store.update_job("job1", status="partial", success=0, failed=1, finished_at="2026-12-23T10:00:00")
    store.update_item("job1", "1", status="failed", reason="403")
    store.reset_for_retry("job1")
    job = store.get_job("job1", with_items=True)
    assert job["status"] == "queued" and job["failed"] == 0 and job["finished_at"] is None
    assert job["items"][0]["status"] == "pending" and job["items"][0]["reason"] is None
    store.create_job("job2", "y", "account", "douyin", {})
    store.add_items("job2", [{"aweme_id": "2", "title": "t2", "type": "图集"}])
    store.update_job("job2", status="running")
    store.update_item("job2", "2", status="running")
    store.mark_interrupted()
    job2 = store.get_job("job2", with_items=True)
    assert job2["status"] == "failed" and job2["error"] == "sidecar interrupted"
    assert job2["items"][0]["status"] == "failed" and job2["items"][0]["reason"] == "interrupted"
    store.close()


def test_works_index_and_stats(tmp_path):
    store = _store(tmp_path)
    store.upsert_work({
        "aweme_id": "w1", "title": "婚纱", "author": "Tsuki", "author_id": "1",
        "media_type": "图集", "create_time": "2026-07-10 01:52:01", "save_time": "2026-12-23T10:00:00",
        "file_path": "C:/x/1.jpg", "file_format": "jpg", "file_size": 10, "is_original": 0,
        "source_job_id": "job1",
    })
    assert store.get_work("w1")["title"] == "婚纱"
    assert [w["aweme_id"] for w in store.list_works(query="婚纱")] == ["w1"]
    assert [w["aweme_id"] for w in store.list_works(query="不存在")] == []
    assert store.recent_works(5)[0]["aweme_id"] == "w1"
    store.create_job("job1", "x", "account", "douyin", {})
    store.add_items("job1", [{"aweme_id": "w1", "title": "婚纱", "type": "图集"}])
    store.update_item("job1", "w1", status="done")
    store.update_job("job1", status="completed")
    stats = store.stats_today()
    assert stats["saved"] == 1 and stats["in_progress"] == 0 and stats["needs_attention"] == 0
    store.close()


def test_stats_today_dedupes_aweme_id_across_jobs(tmp_path):
    store = _store(tmp_path)
    for job_id in ("job1", "job2"):
        store.create_job(job_id, "x", "detail", "douyin", {})
        store.add_items(job_id, [{"aweme_id": "w1", "title": "婚纱", "type": "图集"}])
        store.update_item(job_id, "w1", status="done")
        store.update_job(job_id, status="completed")
    assert store.stats_today()["saved"] == 1
    store.close()


def test_needs_attention_counts_cancelled_job_items(tmp_path):
    store = _store(tmp_path)
    store.create_job("job1", "x", "account", "douyin", {})
    store.add_items("job1", [{"aweme_id": "1", "title": "t1", "type": "视频"}])
    store.update_item("job1", "1", status="failed", reason="403")
    store.update_job("job1", status="cancelled")
    assert store.stats_today()["needs_attention"] == 1
    store.close()


def test_mark_interrupted_recomputes_counters(tmp_path):
    store = _store(tmp_path)
    store.create_job("job1", "x", "account", "douyin", {})
    store.add_items("job1", [
        {"aweme_id": "1", "title": "t1", "type": "视频"},
        {"aweme_id": "2", "title": "t2", "type": "视频"},
    ])
    store.update_job("job1", status="running")
    store.update_item("job1", "1", status="done", file_path="/tmp/1.mp4")
    store.update_item("job1", "2", status="running")
    store.mark_interrupted()
    job = store.get_job("job1", with_items=True)
    assert job["status"] == "failed" and job["error"] == "sidecar interrupted"
    by_id = {i["aweme_id"]: i for i in job["items"]}
    assert by_id["1"]["status"] == "done" and by_id["1"]["file_path"] == "/tmp/1.mp4"
    assert by_id["2"]["status"] == "failed" and by_id["2"]["reason"] == "interrupted"
    assert job["success"] == 1 and job["failed"] == 1 and job["skipped"] == 0
    store.close()


def test_queued_job_counts_as_in_progress(tmp_path):
    store = _store(tmp_path)
    store.create_job("job1", "x", "detail", "douyin", {})
    assert store.stats_today()["in_progress"] == 1
    store.close()


def test_update_item_inserts_unannounced_item(tmp_path):
    store = _store(tmp_path)
    store.create_job("job1", "x", "detail", "douyin", {})
    store.update_item("job1", "new1", status="done", file_path="/tmp/new1.mp4")
    items = store.list_items("job1")
    assert len(items) == 1 and items[0]["aweme_id"] == "new1"
    assert items[0]["status"] == "done" and items[0]["file_path"] == "/tmp/new1.mp4"
    store.close()


def test_create_job_persists_payload(tmp_path):
    store = _store(tmp_path)
    payload = {"platform": "douyin", "kind": "collect_music", "ids": [], "collect_id": "c1"}
    job = store.create_job("job1", "favorites:music", "collect_music", "douyin", {}, payload=payload)
    assert job["payload"] == payload
    assert store.get_job("job1")["payload"] == payload
    assert store.list_jobs()[0]["payload"] == payload
    store.reset_for_retry("job1")
    assert store.get_job("job1")["payload"] == payload
    store.close()


def test_create_job_payload_defaults_to_none(tmp_path):
    store = _store(tmp_path)
    job = store.create_job("job1", "x", "detail", "douyin", {})
    assert job["payload"] is None
    assert store.get_job("job1")["payload"] is None
    store.close()


def test_old_db_without_payload_json_is_migrated(tmp_path):
    path = tmp_path / "jobs.db"
    conn = sqlite3.connect(str(path))
    conn.executescript(
        """
        CREATE TABLE jobs (
            id TEXT PRIMARY KEY,
            source_text TEXT NOT NULL,
            kind TEXT NOT NULL,
            platform TEXT NOT NULL,
            status TEXT NOT NULL,
            total INTEGER NOT NULL DEFAULT 0,
            success INTEGER NOT NULL DEFAULT 0,
            skipped INTEGER NOT NULL DEFAULT 0,
            failed INTEGER NOT NULL DEFAULT 0,
            error TEXT,
            options_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            started_at TEXT,
            finished_at TEXT
        );
        INSERT INTO jobs (id, source_text, kind, platform, status, options_json, created_at)
        VALUES ('old1', 'favorites:music', 'collect_music', 'douyin', 'failed', '{}', '2026-12-23T10:00:00');
        """
    )
    conn.commit()
    conn.close()

    store = JobStore(path)
    old = store.get_job("old1")
    assert old["status"] == "failed" and old["payload"] is None
    job = store.create_job("job2", "favorites:music", "collect_music", "douyin", {}, payload={"kind": "collect_music"})
    assert job["payload"] == {"kind": "collect_music"}
    store.close()

    conn = sqlite3.connect(str(path))
    columns = {row[1] for row in conn.execute("PRAGMA table_info(jobs)").fetchall()}
    conn.close()
    assert "payload_json" in columns

    # Re-opening an already migrated database keeps the data.
    store = JobStore(path)
    assert store.get_job("old1")["payload"] is None
    assert store.get_job("job2")["payload"] == {"kind": "collect_music"}
    store.close()
