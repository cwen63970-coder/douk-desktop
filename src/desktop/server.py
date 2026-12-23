from __future__ import annotations

import asyncio
import re
import secrets
from contextlib import asynccontextmanager
from typing import Any, Awaitable

from fastapi import Depends, FastAPI, Header, HTTPException, Query, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from .link_service import LinkParseError
from .settings_bridge import SettingsError

__all__ = ["create_app"]

# Real Douyin sec_uids are long base64url tokens (50+ chars) starting with "MS4w".
# The link parser accepts any path segment after /user/, so validate the shape
# here to reject placeholders or truncated ids early.
_DOUYIN_SEC_UID = re.compile(r"MS4w[A-Za-z0-9_-]{20,}")


class ParseRequest(BaseModel):
    text: str
    platform: str = "auto"


class JobCreateRequest(BaseModel):
    text: str
    platform: str = "auto"
    options: dict[str, Any] = Field(default_factory=dict)


class SettingsPatch(BaseModel):
    values: dict[str, Any] = Field(default_factory=dict)
    owner_url: str | None = None


class CookieRequest(BaseModel):
    cookie: str


class CollectDownloadRequest(BaseModel):
    collect_id: str
    collect_name: str = ""


def create_app(service) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        await service.start()
        try:
            yield
        finally:
            await service.stop()

    app = FastAPI(title="DouK Desktop Sidecar", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def _token_ok(provided: str | None) -> bool:
        # Fail closed when no token is configured; compare UTF-8 bytes because
        # compare_digest rejects non-ASCII str with TypeError (would be a 500).
        if not service.token or not isinstance(provided, str):
            return False
        return secrets.compare_digest(
            provided.encode("utf-8"), service.token.encode("utf-8")
        )

    def require_token(x_desktop_token: str = Header(default="")) -> None:
        if not _token_ok(x_desktop_token):
            raise HTTPException(status_code=401, detail="无效的令牌")

    def ensure_idle(detail: str) -> None:
        if service.jobs.is_busy():
            raise HTTPException(status_code=409, detail=detail)

    @app.get("/health", dependencies=[Depends(require_token)])
    async def health():
        return {"ok": True, "volume": str(service.volume)}

    @app.post("/api/links/parse", dependencies=[Depends(require_token)])
    async def parse_link(body: ParseRequest):
        try:
            return await service.links.parse(body.text, body.platform)
        except LinkParseError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/jobs", dependencies=[Depends(require_token)])
    async def create_job(body: JobCreateRequest):
        try:
            return await service.jobs.submit_link(body.text, body.platform, body.options)
        except LinkParseError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/jobs", dependencies=[Depends(require_token)])
    async def list_jobs():
        return service.store.list_jobs()

    @app.get("/api/jobs/{job_id}", dependencies=[Depends(require_token)])
    async def get_job(job_id: str):
        job = service.store.get_job(job_id, with_items=True)
        if not job:
            raise HTTPException(status_code=404, detail="任务不存在")
        return job

    @app.post("/api/jobs/{job_id}/cancel", dependencies=[Depends(require_token)])
    async def cancel_job(job_id: str):
        try:
            return await service.jobs.cancel_job(job_id)
        except ValueError as exc:
            raise HTTPException(status_code=404, detail=str(exc))

    @app.post("/api/jobs/{job_id}/retry", dependencies=[Depends(require_token)])
    async def retry_job(job_id: str):
        try:
            return await service.jobs.retry_job(job_id)
        except (ValueError, LinkParseError) as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/settings", dependencies=[Depends(require_token)])
    async def get_settings():
        return service.bridge.get_public()

    @app.put("/api/settings", dependencies=[Depends(require_token)])
    async def update_settings(body: SettingsPatch):
        ensure_idle("有任务进行中，请等待完成后再修改设置")
        changed = bool(body.values) or body.owner_url is not None
        try:
            if body.values:
                service.bridge.update(body.values)
            if body.owner_url is not None:
                service.bridge.set_owner_url(body.owner_url)
        except SettingsError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        if changed:
            await service.engine.reload()
        return service.bridge.get_public()

    @app.post("/api/accounts/{platform}/cookie", dependencies=[Depends(require_token)])
    async def set_cookie(platform: str, body: CookieRequest):
        ensure_idle("有任务进行中，请等待完成后再修改 Cookie")
        try:
            service.bridge.set_cookie(platform, body.cookie)
        except SettingsError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        await service.engine.reload()
        return service.bridge.get_public()

    @app.delete("/api/accounts/{platform}/cookie", dependencies=[Depends(require_token)])
    async def clear_cookie(platform: str):
        ensure_idle("有任务进行中，请等待完成后再修改 Cookie")
        try:
            service.bridge.clear_cookie(platform)
        except SettingsError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        await service.engine.reload()
        return service.bridge.get_public()

    async def _owner_sec_uid() -> str:
        # get_public() degrades gracefully on a corrupt settings.json.
        public = service.bridge.get_public()
        url = public.get("owner_url") or ""
        if not url:
            detail = (public.get("_meta") or {}).get("settings_error") or "请先在设置页填写「我的主页链接」（owner_url）"
            raise HTTPException(status_code=400, detail=detail)
        try:
            parsed = await service.links.parse(url, "douyin")
        except LinkParseError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        sec_uid = parsed.get("sec_uid") if parsed.get("kind") == "account" else None
        if not isinstance(sec_uid, str) or not _DOUYIN_SEC_UID.fullmatch(sec_uid):
            raise HTTPException(status_code=400, detail="我的主页链接必须是抖音博主主页链接")
        return sec_uid

    @app.post("/api/favorites/likes", dependencies=[Depends(require_token)])
    async def download_likes():
        sec_uid = await _owner_sec_uid()
        return await service.jobs.submit_job(
            "account", "douyin", "favorites:likes", {"sec_uid": sec_uid}, {"tab": "favorite"}
        )

    @app.post("/api/favorites/collection", dependencies=[Depends(require_token)])
    async def download_collection():
        sec_uid = await _owner_sec_uid()
        return await service.jobs.submit_job(
            "collection", "douyin", "favorites:collection", {"sec_uid": sec_uid}, {}
        )

    @app.get("/api/favorites/collects", dependencies=[Depends(require_token)])
    async def list_collects():
        try:
            return await service.engine.get_collects_list()
        except (RuntimeError, ValueError, LinkParseError) as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/favorites/collects", dependencies=[Depends(require_token)])
    async def download_collect(body: CollectDownloadRequest):
        return await service.jobs.submit_job(
            "collects",
            "douyin",
            "favorites:collects",
            {"collect_id": body.collect_id, "collect_name": body.collect_name},
            {},
        )

    @app.post("/api/favorites/music", dependencies=[Depends(require_token)])
    async def download_music():
        return await service.jobs.submit_job("collect_music", "douyin", "favorites:music", {}, {})

    @app.get("/api/stats/today", dependencies=[Depends(require_token)])
    async def stats_today():
        return service.store.stats_today()

    @app.get("/api/archive/works", dependencies=[Depends(require_token)])
    async def list_works(author: str | None = None, media_type: str | None = None, q: str | None = None):
        return service.archive.list_works(author=author, media_type=media_type, query=q)

    @app.get("/api/archive/works/{aweme_id}", dependencies=[Depends(require_token)])
    async def get_work(aweme_id: str):
        work = service.archive.get_work(aweme_id)
        if not work:
            raise HTTPException(status_code=404, detail="作品不存在")
        return work

    @app.get("/api/archive/thumb/{aweme_id}")
    async def thumb(aweme_id: str, token: str = Query(default="")):
        if not _token_ok(token):
            raise HTTPException(status_code=401, detail="无效的令牌")
        path = await asyncio.to_thread(service.archive.ensure_thumb, aweme_id)
        if not path or not path.is_file():
            raise HTTPException(status_code=404, detail="暂无缩略图")
        return FileResponse(path)

    @app.websocket("/ws")
    async def websocket(ws: WebSocket, token: str = Query(default="")):
        if not _token_ok(token):
            await ws.close(code=4401)
            return
        await ws.accept()
        queue = service.bus.subscribe()
        # The connection is push-only, so watch receive() alongside the event
        # queue: an idle client disconnect is only noticed by receive(), and
        # without this the handler would stay parked on queue.get() forever,
        # leaking the subscription and blocking graceful shutdown.
        def _consume(task: asyncio.Task) -> None:
            # Mark helper-task failures as retrieved so they never surface as
            # "Task exception was never retrieved" on shutdown.
            if not task.cancelled():
                task.exception()

        def _spawn(coro: Awaitable) -> asyncio.Task:
            task = asyncio.create_task(coro)
            task.add_done_callback(_consume)
            return task

        receiver = _spawn(ws.receive())
        getter = _spawn(queue.get())
        try:
            while True:
                done, _ = await asyncio.wait({receiver, getter}, return_when=asyncio.FIRST_COMPLETED)
                if receiver in done:
                    # A frame or disconnect from the client ends this push-only stream.
                    try:
                        receiver.result()
                    except Exception:
                        pass
                    break
                event = getter.result()
                await ws.send_json(event)
                getter = _spawn(queue.get())
        except Exception:
            # Send failures / disconnects simply end the subscription.
            pass
        finally:
            # Unsubscribe before any await: task cancellation (disconnect or
            # shutdown) can interrupt the awaits below and skip later cleanup.
            service.bus.unsubscribe(queue)
            receiver.cancel()
            getter.cancel()
            # asyncio.wait, not gather(return_exceptions=True): gather turns a
            # cancelled child into a fresh CancelledError(""), which loses the
            # server's cancellation message and escapes its cancel scope.
            await asyncio.wait({receiver, getter})

    return app
