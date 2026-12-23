from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime
from pathlib import Path
from typing import Any

__all__ = ["JobStore"]

JOB_UPDATABLE = {"status", "total", "success", "skipped", "failed", "error", "started_at", "finished_at", "options_json"}
ITEM_FIELDS = {"title", "type", "status", "reason", "file_path"}

_SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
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
    payload_json TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
);
CREATE TABLE IF NOT EXISTS job_items (
    job_id TEXT NOT NULL,
    aweme_id TEXT NOT NULL,
    title TEXT,
    type TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    reason TEXT,
    file_path TEXT,
    updated_at TEXT,
    PRIMARY KEY (job_id, aweme_id)
);
CREATE TABLE IF NOT EXISTS works_index (
    aweme_id TEXT PRIMARY KEY,
    title TEXT,
    author TEXT,
    author_id TEXT,
    media_type TEXT,
    create_time TEXT,
    save_time TEXT,
    file_path TEXT,
    file_format TEXT,
    file_size INTEGER,
    is_original INTEGER NOT NULL DEFAULT 0,
    source_job_id TEXT
);
"""


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%dT%H:%M:%S")


class JobStore:
    def __init__(self, path: Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.executescript(_SCHEMA)
        columns = {row[1] for row in self._conn.execute("PRAGMA table_info(jobs)").fetchall()}
        if "payload_json" not in columns:
            # Databases created before payload persistence was added.
            self._conn.execute("ALTER TABLE jobs ADD COLUMN payload_json TEXT")
        self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    @staticmethod
    def _decode_job(row: sqlite3.Row | None) -> dict[str, Any] | None:
        if row is None:
            return None
        job = dict(row)
        try:
            job["options"] = json.loads(job.get("options_json") or "{}")
        except json.JSONDecodeError:
            job["options"] = {}
        try:
            payload = json.loads(job.get("payload_json") or "null")
        except (json.JSONDecodeError, TypeError):
            payload = None
        job["payload"] = payload if isinstance(payload, dict) else None
        return job

    def create_job(
        self,
        job_id: str,
        source_text: str,
        kind: str,
        platform: str,
        options: dict | None = None,
        payload: dict | None = None,
    ) -> dict[str, Any]:
        options = options or {}
        payload_json = json.dumps(payload, ensure_ascii=False) if payload is not None else None
        with self._lock:
            self._conn.execute(
                """INSERT INTO jobs (id, source_text, kind, platform, status, options_json, payload_json, created_at)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (job_id, source_text, kind, platform, "queued", json.dumps(options, ensure_ascii=False), payload_json, _now()),
            )
            self._conn.commit()
            return self._decode_job(self._conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone())

    def update_job(self, job_id: str, **fields: Any) -> None:
        clean = {k: v for k, v in fields.items() if k in JOB_UPDATABLE}
        if not clean:
            return
        with self._lock:
            sets = ", ".join(f"{k}=?" for k in clean)
            self._conn.execute(f"UPDATE jobs SET {sets} WHERE id=?", (*clean.values(), job_id))
            self._conn.commit()

    def get_job(self, job_id: str, with_items: bool = False) -> dict[str, Any] | None:
        with self._lock:
            job = self._decode_job(self._conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone())
            if job and with_items:
                job["items"] = self.list_items(job_id)
            return job

    def list_jobs(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM jobs ORDER BY created_at DESC, rowid DESC LIMIT ?", (limit,)
            ).fetchall()
            return [job for r in rows if (job := self._decode_job(r)) is not None]

    def add_items(self, job_id: str, items: list[dict[str, Any]]) -> None:
        now = _now()
        with self._lock:
            for item in items:
                aweme_id = str(item.get("aweme_id") or "").strip()
                if not aweme_id:
                    continue
                self._conn.execute(
                    """INSERT OR REPLACE INTO job_items (job_id, aweme_id, title, type, status, reason, file_path, updated_at)
                       VALUES (?,?,?,?, 'pending', NULL, NULL, ?)""",
                    (job_id, aweme_id, item.get("title") or "", item.get("type") or "", now),
                )
            total = self._conn.execute(
                "SELECT COUNT(*) FROM job_items WHERE job_id=?", (job_id,)
            ).fetchone()[0]
            self._conn.execute("UPDATE jobs SET total=? WHERE id=?", (int(total), job_id))
            self._conn.commit()

    def update_item(self, job_id: str, aweme_id: str, **fields: Any) -> None:
        clean = {k: v for k, v in fields.items() if k in ITEM_FIELDS}
        now = _now()
        with self._lock:
            exists = self._conn.execute(
                "SELECT 1 FROM job_items WHERE job_id=? AND aweme_id=?", (job_id, aweme_id)
            ).fetchone()
            if exists:
                clean["updated_at"] = now
                sets = ", ".join(f"{k}=?" for k in clean)
                self._conn.execute(
                    f"UPDATE job_items SET {sets} WHERE job_id=? AND aweme_id=?", (*clean.values(), job_id, aweme_id)
                )
            else:
                row = {"job_id": job_id, "aweme_id": aweme_id, "title": "", "type": "", "status": "pending", "reason": None, "file_path": None, **clean, "updated_at": now}
                self._conn.execute(
                    """INSERT INTO job_items (job_id, aweme_id, title, type, status, reason, file_path, updated_at)
                       VALUES (:job_id,:aweme_id,:title,:type,:status,:reason,:file_path,:updated_at)""",
                    row,
                )
            self._conn.commit()

    def list_items(self, job_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM job_items WHERE job_id=? ORDER BY rowid", (job_id,)).fetchall()
            return [dict(r) for r in rows]

    def reset_for_retry(self, job_id: str) -> None:
        now = _now()
        with self._lock:
            self._conn.execute(
                """UPDATE jobs SET status='queued', total=0, success=0, skipped=0, failed=0,
                   error=NULL, started_at=NULL, finished_at=NULL WHERE id=?""",
                (job_id,),
            )
            self._conn.execute(
                "UPDATE job_items SET status='pending', reason=NULL, updated_at=? WHERE job_id=?", (now, job_id)
            )
            self._conn.commit()

    def mark_interrupted(self) -> None:
        now = _now()
        with self._lock:
            active = [r[0] for r in self._conn.execute(
                "SELECT id FROM jobs WHERE status IN ('queued','parsing','collecting','running')"
            )]
            for job_id in active:
                self._conn.execute(
                    "UPDATE jobs SET status='failed', error='sidecar interrupted', finished_at=? WHERE id=?", (now, job_id)
                )
                self._conn.execute(
                    "UPDATE job_items SET status='failed', reason='interrupted', updated_at=? WHERE job_id=? AND status IN ('pending','running')",
                    (now, job_id),
                )
                self._conn.execute(
                    """UPDATE jobs SET
                         success=(SELECT COUNT(*) FROM job_items WHERE job_id=? AND status='done'),
                         skipped=(SELECT COUNT(*) FROM job_items WHERE job_id=? AND status='skipped'),
                         failed=(SELECT COUNT(*) FROM job_items WHERE job_id=? AND status='failed')
                       WHERE id=?""",
                    (job_id, job_id, job_id, job_id),
                )
            self._conn.commit()

    def upsert_work(self, work: dict[str, Any]) -> None:
        values = {
            "aweme_id": str(work["aweme_id"]),
            "title": work.get("title") or "",
            "author": work.get("author") or "",
            "author_id": str(work.get("author_id") or ""),
            "media_type": work.get("media_type") or "",
            "create_time": work.get("create_time") or "",
            "save_time": work.get("save_time") or _now(),
            "file_path": work.get("file_path") or "",
            "file_format": work.get("file_format") or "",
            "file_size": int(work.get("file_size") or 0),
            "is_original": int(work.get("is_original") or 0),
            "source_job_id": work.get("source_job_id") or "",
        }
        with self._lock:
            self._conn.execute(
                """INSERT INTO works_index (aweme_id,title,author,author_id,media_type,create_time,save_time,file_path,file_format,file_size,is_original,source_job_id)
                   VALUES (:aweme_id,:title,:author,:author_id,:media_type,:create_time,:save_time,:file_path,:file_format,:file_size,:is_original,:source_job_id)
                   ON CONFLICT(aweme_id) DO UPDATE SET
                     title=excluded.title, author=excluded.author, author_id=excluded.author_id, media_type=excluded.media_type,
                     create_time=excluded.create_time, save_time=excluded.save_time, file_path=excluded.file_path,
                     file_format=excluded.file_format, file_size=excluded.file_size, is_original=excluded.is_original,
                     source_job_id=excluded.source_job_id""",
                values,
            )
            self._conn.commit()

    def get_work(self, aweme_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM works_index WHERE aweme_id=?", (str(aweme_id),)).fetchone()
            return dict(row) if row else None

    def list_works(self, author: str | None = None, media_type: str | None = None, query: str | None = None, limit: int = 500) -> list[dict[str, Any]]:
        sql = "SELECT * FROM works_index WHERE 1=1"
        args: list[Any] = []
        if author:
            sql += " AND author=?"
            args.append(author)
        if media_type:
            sql += " AND media_type=?"
            args.append(media_type)
        if query:
            escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            sql += " AND (title LIKE ? ESCAPE '\\' OR author LIKE ? ESCAPE '\\')"
            args.extend([f"%{escaped}%", f"%{escaped}%"])
        sql += " ORDER BY save_time DESC, rowid DESC LIMIT ?"
        args.append(limit)
        with self._lock:
            return [dict(r) for r in self._conn.execute(sql, args).fetchall()]

    def recent_works(self, limit: int = 12) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM works_index ORDER BY save_time DESC, rowid DESC LIMIT ?", (limit,)).fetchall()
            return [dict(r) for r in rows]

    def stats_today(self) -> dict[str, int]:
        today = datetime.now().strftime("%Y-%m-%d")
        with self._lock:
            saved = self._conn.execute(
                "SELECT COUNT(DISTINCT aweme_id) FROM job_items WHERE status='done' AND substr(updated_at,1,10)=?", (today,)
            ).fetchone()[0]
            in_progress = self._conn.execute(
                "SELECT COUNT(*) FROM jobs WHERE status IN ('queued','parsing','collecting','running')"
            ).fetchone()[0]
            needs = self._conn.execute(
                """SELECT COUNT(*) FROM job_items i JOIN jobs j ON i.job_id=j.id
                   WHERE i.status='failed' AND j.status IN ('partial','failed','cancelled')"""
            ).fetchone()[0]
        return {"saved": int(saved), "in_progress": int(in_progress), "needs_attention": int(needs)}
