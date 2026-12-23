from __future__ import annotations

import io

from ..application.main_terminal import TikTok
from ..config import Parameter, Settings
from ..custom import TEXT_REPLACEMENT
from ..interface import Collects, CollectsMusic, Detail, DetailTikTok
from ..manager import Database, DownloadRecorder
from ..module import Cookie
from ..tools import ColorfulConsole
from .progress_bus import EventBus, UiLogger

__all__ = ["DesktopTikTok", "Engine"]


class DesktopTikTok(TikTok):
    """Upstream TikTok class with hooks for the desktop sidecar.

    Reuses the exact upstream flows; only captures the normalized work list
    passed to ``download_detail_batch`` so the job manager can persist it.
    """

    def __init__(self, parameter, database):
        super().__init__(parameter, database, server_mode=True)
        self.current_items: list[dict] = []
        self.items_callback = None

    def _notify_items(self, data) -> None:
        self.current_items = list(data or [])
        if self.items_callback is not None:
            self.items_callback(self.current_items)

    async def download_detail_batch(self, data, *args, **kwargs):
        self._notify_items(data)
        return await super().download_detail_batch(data, *args, **kwargs)

    async def run_single_detail(self, ids: list[str], tiktok: bool = False) -> None:
        processor = DetailTikTok if tiktok else Detail
        raw = []
        for detail_id in ids:
            data = await processor(self.parameter, None, None, detail_id).run()
            if data:
                raw.append(data)
        if not any(raw):
            return
        root, params, logger = self.record.run(self.parameter)
        async with logger(root, console=self.console, **params) as recorder:
            normalized = await self.extractor.run(raw, recorder, tiktok=tiktok)
        if not normalized:
            return
        self._notify_items(normalized)
        await self.downloader.run(normalized, "detail", tiktok=tiktok)

    async def run_collect_music(self) -> None:
        raw = await CollectsMusic(self.parameter).run()
        if not any(raw):
            return
        data = await self.extractor.run(raw, None, "music")
        if not data:
            return
        self._notify_items(data)
        await self.downloader.run(data, type_="music")


class Engine:
    """Owns the upstream Parameter / Database / DesktopTikTok for the sidecar."""

    def __init__(self, bridge, bus: EventBus):
        self.bridge = bridge
        self.bus = bus
        self.console = ColorfulConsole(debug=False, file=io.StringIO())
        self.db: Database | None = None
        self.parameter: Parameter | None = None
        self.tk: DesktopTikTok | None = None
        self._db_entered = False
        self._params_ready = False

    @property
    def links(self):
        return self.tk.links

    @property
    def links_tiktok(self):
        return self.tk.links_tiktok

    async def start(self) -> None:
        UiLogger.bus = self.bus
        if self.db is None:
            self.db = Database()
            await self.db.__aenter__()
            self._db_entered = True
        await self.reload()

    async def reload(self) -> None:
        if self.parameter is not None:
            try:
                await self.parameter.close_client()
            except Exception:
                pass
        settings = Settings(self.bridge.volume, self.console)
        values = settings.read()
        cookie = Cookie(settings, self.console)
        recorder = DownloadRecorder(self.db, True, self.console)
        self.parameter = Parameter(
            settings,
            cookie,
            logger=UiLogger,
            console=self.console,
            **values,
            recorder=recorder,
        )
        self.parameter.set_headers_cookie()
        self.parameter.CLEANER.set_rule(TEXT_REPLACEMENT, True)
        self.tk = DesktopTikTok(self.parameter, self.db)
        self._params_ready = False

    async def ensure_params(self) -> None:
        if self._params_ready or self.parameter is None:
            return
        try:
            await self.parameter.update_params()
        except Exception:
            pass
        self._params_ready = True

    async def execute(self, job: dict, hooks) -> list[dict]:
        await self.ensure_params()
        tk = self.tk
        if tk is None:
            raise RuntimeError("engine not started")
        options = job.get("options") or {}
        saved = {
            "original_quality": tk.extractor.original_quality,
            "music": tk.downloader.music,
            "dynamic_cover": tk.downloader.dynamic_cover,
            "static_cover": tk.downloader.static_cover,
        }
        if options.get("quality") in ("original", "highest"):
            tk.extractor.original_quality = options["quality"] == "original"
        for key in ("music", "dynamic_cover", "static_cover"):
            if isinstance(options.get(key), bool):
                setattr(tk.downloader, key, options[key])
        tk.current_items = []
        tk.items_callback = hooks.on_items
        tk.downloader.event_hook = hooks.on_file_event
        tk.downloader.cancel_event = hooks.cancel_event
        try:
            kind = job["kind"]
            tiktok = job["platform"] == "tiktok"
            if kind == "detail":
                await tk.run_single_detail(list(job.get("ids") or []), tiktok)
            elif kind == "account":
                await tk.deal_account_detail(
                    0,
                    job["sec_uid"],
                    tab=options.get("tab", "post"),
                    tiktok=tiktok,
                )
            elif kind == "mix":
                await tk.deal_mix_detail(
                    job.get("is_mix", True),
                    job["mix_ref"],
                    tiktok=tiktok,
                    mix_title=job.get("mix_title") or "",
                )
            elif kind == "collects":
                await tk._deal_collects_data(job.get("collect_name") or "", job["collect_id"])
            elif kind == "collection":
                await tk._deal_collection_data(job["sec_uid"])
            elif kind == "collect_music":
                await tk.run_collect_music()
            else:
                raise ValueError(f"unsupported job kind: {kind}")
        finally:
            tk.items_callback = None
            tk.downloader.event_hook = None
            tk.downloader.cancel_event = None
            tk.extractor.original_quality = saved["original_quality"]
            tk.downloader.music = saved["music"]
            tk.downloader.dynamic_cover = saved["dynamic_cover"]
            tk.downloader.static_cover = saved["static_cover"]
        return list(tk.current_items)

    async def get_collects_list(self) -> list[dict]:
        await self.ensure_params()
        raw = await Collects(self.parameter).run()
        if not raw:
            return []
        return self.tk.extractor.extract_collects_info(raw)

    async def stop(self) -> None:
        if self.parameter is not None:
            try:
                await self.parameter.close_client()
            except Exception:
                pass
            self.parameter = None
        if self.db is not None and self._db_entered:
            try:
                await self.db.close()
            except Exception:
                pass
            self._db_entered = False
            self.db = None
