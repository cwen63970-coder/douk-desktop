from __future__ import annotations

from pathlib import Path

from .archive import ArchiveService
from .engine import Engine
from .job_manager import JobManager
from .job_store import JobStore
from .link_service import LinkService
from .progress_bus import EventBus
from .settings_bridge import SettingsBridge

__all__ = ["DesktopService"]


class DesktopService:
    def __init__(self, volume: Path, token: str = ""):
        if not token:
            # An empty token would otherwise fail open on the HTTP/WS auth checks.
            raise ValueError("sidecar token is required")
        self.volume = Path(volume)
        self.token = token
        desktop_dir = self.volume / "desktop"
        desktop_dir.mkdir(parents=True, exist_ok=True)
        self.bus = EventBus()
        self.store = JobStore(desktop_dir / "jobs.db")
        self.bridge = SettingsBridge(self.volume)
        self.engine = Engine(self.bridge, self.bus)
        self.archive = ArchiveService(self.store, self.bridge)
        self.links = LinkService(self.engine)
        self.jobs = JobManager(self.store, self.bridge, self.bus, self.engine, self.links)

    async def start(self) -> None:
        await self.jobs.start()
        try:
            self.archive.index_legacy_works()
        except Exception:
            pass

    async def stop(self) -> None:
        await self.jobs.stop()
        self.store.close()
