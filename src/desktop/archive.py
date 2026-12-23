from __future__ import annotations

import os
import re
import shutil
import sqlite3
import subprocess
from pathlib import Path

from PIL import Image

from .settings_bridge import SettingsError

__all__ = ["ArchiveService"]

IMAGE_EXTS = {".jpg", ".jpeg", ".webp", ".png"}
MEDIA_EXTS = IMAGE_EXTS | {".mp4"}


def _quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


class ArchiveService:
    def __init__(self, store, bridge):
        self.store = store
        self.bridge = bridge

    @property
    def volume(self) -> Path:
        return Path(self.bridge.volume)

    def list_works(self, author=None, media_type=None, query=None):
        return self.store.list_works(author=author, media_type=media_type, query=query)

    def get_work(self, aweme_id: str):
        return self.store.get_work(aweme_id)

    def ensure_thumb(self, aweme_id: str, index: int = 0) -> Path | None:
        aweme_id = str(aweme_id or "")
        # aweme_id becomes part of the thumbnail filename; reject path-like values.
        if not aweme_id or "/" in aweme_id or "\\" in aweme_id or ".." in aweme_id:
            return None
        work = self.store.get_work(aweme_id)
        if not work:
            return None
        src = Path(work.get("file_path") or "")
        if not src.is_file():
            return None
        out_dir = self.volume / "desktop" / "thumbs"
        out_dir.mkdir(parents=True, exist_ok=True)
        ext = src.suffix.lower()
        if ext in IMAGE_EXTS:
            out = out_dir / f"{aweme_id}_{index}.webp"
            try:
                if out.exists() and out.stat().st_mtime >= src.stat().st_mtime:
                    return out
                with Image.open(src) as im:
                    im = im.convert("RGB")
                    im.thumbnail((320, 320))
                    im.save(out, "WEBP", quality=80)
                return out
            except Exception:
                return None
        if ext == ".mp4":
            ffmpeg = shutil.which("ffmpeg")
            if not ffmpeg:
                return None
            out = out_dir / f"{aweme_id}_{index}.jpg"
            if out.exists() and out.stat().st_mtime >= src.stat().st_mtime:
                return out
            try:
                subprocess.run(
                    [ffmpeg, "-y", "-ss", "1", "-i", str(src), "-frames:v", "1",
                     "-vf", "scale=320:-2", str(out)],
                    capture_output=True,
                    timeout=30,
                )
            except Exception:
                return None
            return out if out.is_file() else None
        return None

    def _legacy_root(self) -> Path:
        try:
            raw = self.bridge.read_all().get("root")
        except SettingsError:
            raw = None
        if isinstance(raw, str) and raw.strip():
            root = Path(raw.strip())
            return root if root.is_absolute() else self.volume / root
        return self.volume

    def index_legacy_works(self) -> int:
        detail_db = self.volume / "Data" / "DetailData.db"
        if not detail_db.is_file():
            return 0
        root = self._legacy_root()
        desktop_dir = os.path.normcase(os.path.abspath(self.volume / "desktop"))
        candidates: list[Path] = []
        if root.is_dir():
            for dirpath, dirnames, filenames in os.walk(root):
                if os.path.normcase(os.path.abspath(dirpath)) == desktop_dir:
                    dirnames[:] = []
                    continue
                base = Path(dirpath)
                for name in dirnames:
                    candidates.append(base / name)
                for name in filenames:
                    if not name.startswith("."):
                        candidates.append(base / name)
        count = 0
        con = sqlite3.connect(detail_db.resolve().as_uri() + "?mode=ro", uri=True)
        con.row_factory = sqlite3.Row
        try:
            tables = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")]
            for table in tables:
                ident = _quote_ident(table)
                cols = {r[1] for r in con.execute(f"PRAGMA table_info({ident})")}
                if not {"作品ID", "发布时间", "作品描述"} <= cols:
                    continue
                for row in con.execute(f"SELECT * FROM {ident}"):
                    data = dict(row)
                    aweme_id = str(data.get("作品ID") or "").strip()
                    if not aweme_id or self.store.get_work(aweme_id):
                        continue
                    matches = self._match_legacy_path(data, candidates)
                    main_file = self._pick_main_file(matches)
                    if not main_file:
                        continue
                    self.store.upsert_work(
                        {
                            "aweme_id": aweme_id,
                            "title": data.get("作品描述") or "",
                            "author": data.get("账号昵称") or "",
                            "author_id": str(data.get("UID") or ""),
                            "media_type": data.get("作品类型") or "",
                            "create_time": data.get("发布时间") or "",
                            "save_time": data.get("采集时间") or "",
                            "file_path": str(main_file),
                            "file_format": main_file.suffix.lstrip(".").lower(),
                            "file_size": main_file.stat().st_size if main_file.is_file() else 0,
                            "is_original": 0,
                            "source_job_id": "legacy",
                        }
                    )
                    count += 1
        finally:
            con.close()
        return count

    @staticmethod
    def _match_legacy_path(row: dict, candidates: list[Path]) -> list[Path]:
        published = str(row.get("发布时间") or "").strip()
        if not published:
            return []
        stamp = published.replace(":", ".")
        type_text = str(row.get("作品类型") or "").strip()
        desc = re.sub(r"\s+", "", str(row.get("作品描述") or ""))
        matched = [
            p for p in candidates
            if p.name.startswith(stamp) and (not type_text or type_text in p.name)
        ]
        if len(matched) > 1 and desc:
            key = desc[:6]
            narrowed = [p for p in matched if key[:4] in re.sub(r"\s+", "", p.name)]
            if narrowed:
                matched = narrowed
        return matched

    @staticmethod
    def _pick_main_file(matches: list[Path]) -> Path | None:
        for path in matches:
            if path.is_dir():
                files = sorted(
                    f for f in path.iterdir()
                    if f.is_file() and f.suffix.lower() in MEDIA_EXTS
                )
                if files:
                    return files[0]
            elif path.is_file() and path.suffix.lower() in MEDIA_EXTS:
                return path
        return None
