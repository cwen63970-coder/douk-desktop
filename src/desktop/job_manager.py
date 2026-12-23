from __future__ import annotations

import asyncio
import os
import uuid
from datetime import datetime
from pathlib import Path

from .link_service import LinkService

__all__ = ["JobHooks", "JobManager"]


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%dT%H:%M:%S")


class JobHooks:
    def __init__(self, job_id: str, on_items=None, on_file_event=None):
        self.job_id = job_id
        self.cancel_event = asyncio.Event()
        self.on_items = on_items
        self.on_file_event = on_file_event
        self.stats: dict[str, dict] = {}
        self.meta: dict[str, dict] = {}
        self.item_states: dict[str, tuple] = {}
        self.retained_done: set[str] = set()
        self.job_kind: str = ""


class JobManager:
    def __init__(self, store, bridge, bus, engine, link_service=None):
        self.store = store
        self.bridge = bridge
        self.bus = bus
        self.engine = engine
        self.link_service = link_service or LinkService(engine)
        self.queue: asyncio.Queue[str] = asyncio.Queue()
        self._payloads: dict[str, dict] = {}
        self._retained_done: dict[str, set[str]] = {}
        self._hooks: dict[str, JobHooks] = {}
        self._current_job_id: str | None = None
        self._current_hooks: JobHooks | None = None
        self._worker_task: asyncio.Task | None = None

    @property
    def current_job_id(self) -> str | None:
        return self._current_job_id

    def is_busy(self) -> bool:
        # Queued jobs count as busy too: the worker may pick one up at any
        # moment, so settings/cookie edits must wait (server answers 409).
        return self._current_job_id is not None or not self.queue.empty()

    async def start(self) -> None:
        self.store.mark_interrupted()
        await self.engine.start()
        self._worker_task = asyncio.create_task(self._worker())

    async def stop(self) -> None:
        if self._current_hooks is not None:
            self._current_hooks.cancel_event.set()
        if self._worker_task is not None:
            self._worker_task.cancel()
            try:
                await self._worker_task
            except asyncio.CancelledError:
                pass
            except Exception:
                pass
            self._worker_task = None
        await self.engine.stop()

    def _publish(self, event: dict) -> None:
        self.bus.publish(event)

    def _publish_job(self, job_id: str) -> None:
        job = self.store.get_job(job_id)
        if job:
            self._publish({"type": "job.updated", "job": job})

    async def submit_link(self, text: str, platform: str = "auto", options: dict | None = None) -> dict:
        parsed = await self.link_service.parse(text, platform)
        return self._create_job(text, parsed["kind"], parsed["platform"], parsed, options or {})

    async def submit_job(self, kind: str, platform: str, source_text: str, payload: dict, options: dict | None = None) -> dict:
        parsed = {"platform": platform, "kind": kind, "ids": [], **payload}
        return self._create_job(source_text, kind, platform, parsed, options or {})

    def _create_job(self, source_text, kind, platform, parsed, options) -> dict:
        job_id = uuid.uuid4().hex[:12]
        job = self.store.create_job(job_id, source_text, kind, platform, options, payload=parsed)
        self._payloads[job_id] = parsed
        self.queue.put_nowait(job_id)
        self._publish({"type": "job.updated", "job": job})
        self._publish({"type": "stats.updated", "stats": self.store.stats_today()})
        return job

    async def retry_job(self, job_id: str) -> dict:
        job = self.store.get_job(job_id)
        if not job:
            raise ValueError("任务不存在")
        if job["status"] not in ("partial", "failed", "cancelled"):
            raise ValueError("只有失败/部分完成/已取消的任务可以重试")
        # Prefer the payload captured at submit time, then the copy persisted in
        # JobStore (survives a sidecar restart). Favorites jobs are created with
        # submit_job() and have no link that link_service.parse() could rebuild.
        parsed = self._payloads.get(job_id) or job.get("payload")
        if not parsed:
            if str(job["source_text"] or "").startswith("favorites:"):
                raise ValueError("该收藏任务来自上次运行，无法自动重试，请到「收藏与喜欢」重新发起")
            parsed = await self.link_service.parse(job["source_text"], job["platform"])
        # reset_for_retry() re-queues every item, but items that already finished
        # must stay done: upstream will report them as "exists" (skip) on rerun.
        done_ids = {item["aweme_id"] for item in self.store.list_items(job_id) if item["status"] == "done"}
        self.store.reset_for_retry(job_id)
        self._payloads[job_id] = parsed
        self._retained_done[job_id] = done_ids
        self.queue.put_nowait(job_id)
        updated = self.store.get_job(job_id)
        self._publish({"type": "job.updated", "job": updated})
        return updated

    async def cancel_job(self, job_id: str) -> dict:
        job = self.store.get_job(job_id)
        if not job:
            raise ValueError("任务不存在")
        if job["status"] == "queued":
            self.store.update_job(job_id, status="cancelled", finished_at=_now())
            self._publish_job(job_id)
            self._publish({"type": "stats.updated", "stats": self.store.stats_today()})
        elif job["status"] in ("parsing", "collecting", "running"):
            hooks = self._hooks.get(job_id)
            if hooks is not None:
                hooks.cancel_event.set()
        return self.store.get_job(job_id)

    async def _worker(self) -> None:
        while True:
            job_id = await self.queue.get()
            try:
                job = self.store.get_job(job_id)
                if not job or job["status"] != "queued":
                    self._retained_done.pop(job_id, None)
                    continue
                await self._run_job(job_id)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                # Never let an unexpected failure kill the worker: every later job
                # would silently stay queued forever.
                self._handle_worker_error(job_id, exc)
            finally:
                self.queue.task_done()

    def _handle_worker_error(self, job_id: str, exc: Exception) -> None:
        error = str(exc) or exc.__class__.__name__
        try:
            self.store.update_job(job_id, status="failed", error=error, finished_at=_now())
            self._publish_job(job_id)
            self._publish({"type": "stats.updated", "stats": self.store.stats_today()})
        except Exception:  # noqa: BLE001
            pass
        finally:
            self._clear_current(job_id)

    def _clear_current(self, job_id: str) -> None:
        self._current_job_id = None
        self._current_hooks = None
        self._hooks.pop(job_id, None)
        self._retained_done.pop(job_id, None)

    @staticmethod
    def _worker_was_cancelled() -> bool:
        task = asyncio.current_task()
        cancelling = getattr(task, "cancelling", None)
        return bool(cancelling is not None and cancelling() > 0)

    async def _run_job(self, job_id: str) -> None:
        retained_done = self._retained_done.pop(job_id, set())
        job = self.store.get_job(job_id)
        if not job:
            return
        self.store.update_job(job_id, status="parsing", started_at=_now())
        self._publish_job(job_id)
        hooks = JobHooks(job_id)
        hooks.job_kind = job["kind"]
        hooks.retained_done = retained_done
        hooks.on_items = lambda items: self._on_items(job_id, hooks, items)
        hooks.on_file_event = lambda event: self._on_file(job_id, hooks, event)
        self._hooks[job_id] = hooks
        self._current_job_id = job_id
        self._current_hooks = hooks
        options = job.get("options")
        if not isinstance(options, dict):
            options = {}
        payload = dict(self._payloads.get(job_id) or job.get("payload") or {})
        payload.update(
            {
                "id": job_id,
                "source_text": job["source_text"],
                "kind": job["kind"],
                "platform": job["platform"],
                "options": options,
            }
        )
        error: str | None = None
        cancelled = False
        try:
            try:
                await self.engine.execute(payload, hooks)
            except asyncio.CancelledError:
                cancelled = True
            except Exception as exc:  # noqa: BLE001
                error = str(exc) or exc.__class__.__name__
            if hooks.cancel_event.is_set():
                cancelled = True
            if not cancelled:
                # Items that never produced a file event (e.g. extraction failed
                # mid-way) must not stay "pending" and let the job look complete.
                for item in self.store.list_items(job_id):
                    aweme_id = item["aweme_id"]
                    if aweme_id in hooks.stats:
                        continue
                    if aweme_id in hooks.retained_done:
                        # Finished before a retry and not revisited by the rerun.
                        work = self.store.get_work(aweme_id)
                        path = (work or {}).get("file_path") or None
                        hooks.stats[aweme_id] = {"ok": 1, "skip": 0, "fail": 0, "path": path, "error": None}
                        update = {"status": "done", "reason": None}
                        if path is not None:
                            update["file_path"] = path
                        self.store.update_item(job_id, aweme_id, **update)
                    elif item["status"] in ("pending", "running"):
                        hooks.stats[aweme_id] = {"ok": 0, "skip": 0, "fail": 1, "path": None, "error": "未处理"}
                        self.store.update_item(job_id, aweme_id, status="failed", reason="未处理")
            counts = self._summarize(hooks)
            if cancelled:
                status = "cancelled"
            elif error is not None or counts["failed"] > 0:
                if (counts["success"] + counts["skipped"]) > 0:
                    status = "partial"
                else:
                    status = "failed"
                    error = error or "全部作品处理失败"
            elif counts["success"] + counts["skipped"] > 0:
                status = "completed"
            else:
                status = "failed"
                error = error or "未获取到作品数据（链接无效、无权限或触发风控）"
            self.store.update_job(
                job_id,
                status=status,
                success=counts["success"],
                skipped=counts["skipped"],
                failed=counts["failed"],
                error=error,
                finished_at=_now(),
            )
            self._publish_job(job_id)
            self._publish({"type": "stats.updated", "stats": self.store.stats_today()})
        finally:
            self._clear_current(job_id)
        if cancelled and self._worker_was_cancelled():
            # stop() cancelled the worker task itself: let the task end here so
            # stop() can finish instead of awaiting a worker parked on the queue.
            raise asyncio.CancelledError

    def _on_items(self, job_id: str, hooks: JobHooks, items: list[dict]) -> None:
        rows = []
        for item in items or []:
            aweme_id = str(item.get("id") or "").strip()
            if not aweme_id:
                continue
            title = str(item.get("desc") or item.get("title") or "")
            media_type = str(item.get("type") or "")
            hooks.meta[aweme_id] = {
                "title": title,
                "type": media_type,
                "author": str(item.get("nickname") or ""),
                "author_id": str(item.get("uid") or ""),
                "create_time": str(item.get("create_time") or ""),
                "is_original": 0,
            }
            rows.append({"aweme_id": aweme_id, "title": title, "type": media_type})
        if not rows:
            return
        self.store.add_items(job_id, rows)
        stored = self.store.list_items(job_id)
        self.store.update_job(job_id, status="running", total=len(stored))
        self._publish_job(job_id)
        self._publish({"type": "job.items", "job_id": job_id, "items": stored})

    def _on_file(self, job_id: str, hooks: JobHooks, event: dict) -> None:
        if not isinstance(event, dict) or event.get("type") != "file":
            return
        if event.get("role") == "aux" and getattr(hooks, "job_kind", "") != "collect_music":
            return
        aweme_id = str(event.get("id") or "")
        status = event.get("status")
        if not aweme_id or status not in ("ok", "skip", "fail"):
            return
        agg = hooks.stats.setdefault(aweme_id, {"ok": 0, "skip": 0, "fail": 0, "path": None, "error": None})
        if status == "ok":
            agg["ok"] += 1
            if not agg["path"]:
                agg["path"] = event.get("path")
        elif status == "skip":
            if aweme_id in hooks.retained_done:
                # Finished before a retry: upstream reports the file as already
                # existing, but for this job the item is still done.
                agg["ok"] += 1
                if not agg["path"]:
                    work = self.store.get_work(aweme_id)
                    agg["path"] = (work or {}).get("file_path") or None
            else:
                agg["skip"] += 1
        else:
            agg["fail"] += 1
            agg["error"] = event.get("reason") or event.get("error") or "下载失败"
        state = self._item_state(agg)
        if hooks.item_states.get(aweme_id) == state:
            # Gallery items emit one event per file: coalesce events that do
            # not change the item's published state.
            return
        hooks.item_states[aweme_id] = state
        item_status, reason, file_path = state
        update = {"status": item_status, "reason": reason}
        if file_path is not None:
            # Never clear a known file_path (e.g. a skip event carries no path).
            update["file_path"] = file_path
        self.store.update_item(job_id, aweme_id, **update)
        if status == "ok" and file_path and not self.store.get_work(aweme_id):
            meta = hooks.meta.get(aweme_id, {})
            self.store.upsert_work(
                {
                    "aweme_id": aweme_id,
                    "title": meta.get("title", ""),
                    "author": meta.get("author", ""),
                    "author_id": meta.get("author_id", ""),
                    "media_type": meta.get("type", ""),
                    "create_time": meta.get("create_time", ""),
                    "save_time": _now(),
                    "file_path": file_path,
                    "file_format": Path(file_path).suffix.lstrip(".").lower(),
                    "file_size": self._safe_size(file_path, event.get("size")),
                    "is_original": meta.get("is_original", 0),
                    "source_job_id": job_id,
                }
            )
        counts = self._summarize(hooks)
        self.store.update_job(job_id, success=counts["success"], skipped=counts["skipped"], failed=counts["failed"])
        self._publish(
            {
                "type": "job.item",
                "job_id": job_id,
                "item": {
                    "job_id": job_id,
                    "aweme_id": aweme_id,
                    "title": hooks.meta.get(aweme_id, {}).get("title", ""),
                    "status": item_status,
                    "reason": reason,
                    "file_path": file_path,
                },
            }
        )
        self._publish_job(job_id)
        self._publish({"type": "stats.updated", "stats": self.store.stats_today()})

    @staticmethod
    def _item_state(agg: dict):
        if agg["fail"] > 0:
            return "failed", agg["error"] or "下载失败", agg["path"]
        if agg["ok"] > 0:
            return "done", None, agg["path"]
        return "skipped", None, agg["path"]

    @staticmethod
    def _summarize(hooks: JobHooks) -> dict[str, int]:
        out = {"success": 0, "skipped": 0, "failed": 0}
        key = {"done": "success", "skipped": "skipped", "failed": "failed"}
        for agg in hooks.stats.values():
            status, _, _ = JobManager._item_state(agg)
            out[key[status]] += 1
        return out

    @staticmethod
    def _safe_size(path: str, fallback=None) -> int:
        try:
            return os.path.getsize(path)
        except OSError:
            return int(fallback or 0)
