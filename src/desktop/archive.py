from __future__ import annotations

import os
import re
import shutil
import sqlite3
import subprocess
import threading
from pathlib import Path

from PIL import Image

from .settings_bridge import SettingsError

__all__ = ["ArchiveService"]

IMAGE_EXTS = {".jpg", ".jpeg", ".webp", ".png"}
VIDEO_EXTS = {".mp4", ".mov"}
MEDIA_EXTS = IMAGE_EXTS | VIDEO_EXTS

_INDEX_SUFFIX = re.compile(r"_\d+$")
_CREATIONFLAGS = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0

# ffmpeg transcodes are the heaviest part of thumbnail generation; cap how many
# run at once when the async server fans requests out via asyncio.to_thread.
_FFMPEG_SEM = threading.BoundedSemaphore(2)
# Serialize generation per (aweme_id, index) so duplicate concurrent requests
# don't write the same thumbnail/temp file at the same time.
_THUMB_LOCKS: dict[tuple[str, int], threading.Lock] = {}
_THUMB_LOCKS_GUARD = threading.Lock()


def _quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _unlink_quiet(path: Path) -> None:
    try:
        path.unlink()
    except OSError:
        pass


def _thumb_lock(aweme_id: str, index: int) -> threading.Lock:
    key = (aweme_id, index)
    with _THUMB_LOCKS_GUARD:
        lock = _THUMB_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _THUMB_LOCKS[key] = lock
        return lock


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
        if isinstance(index, bool):
            return None
        try:
            index = int(index)
        except (TypeError, ValueError):
            return None
        if index < 0:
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
            with _thumb_lock(aweme_id, index):
                return self._make_image_thumb(src, out)
        if ext in VIDEO_EXTS:
            out = out_dir / f"{aweme_id}_{index}.jpg"
            ffmpeg = self._ffmpeg_path()
            if not ffmpeg:
                return None
            with _thumb_lock(aweme_id, index):
                return self._make_video_thumb(ffmpeg, src, out)
        return None

    @staticmethod
    def _make_image_thumb(src: Path, out: Path) -> Path | None:
        tmp = out.with_name(f".{out.name}.tmp")
        try:
            if out.exists() and out.stat().st_mtime >= src.stat().st_mtime:
                return out
            with Image.open(src) as im:
                im = im.convert("RGB")
                im.thumbnail((320, 320))
                im.save(tmp, "WEBP", quality=80)
            os.replace(tmp, out)
            return out
        except Exception:
            return None
        finally:
            _unlink_quiet(tmp)

    @staticmethod
    def _make_video_thumb(ffmpeg: str, src: Path, out: Path) -> Path | None:
        # Keep the image extension on the temp name so ffmpeg can infer the muxer.
        tmp = out.with_name(f".{out.stem}.tmp{out.suffix}")
        try:
            if out.exists() and out.stat().st_mtime >= src.stat().st_mtime:
                return out
            with _FFMPEG_SEM:
                proc = subprocess.run(
                    [ffmpeg, "-y", "-ss", "1", "-i", str(src), "-frames:v", "1",
                     "-vf", "scale=320:-2", str(tmp)],
                    capture_output=True,
                    timeout=30,
                    creationflags=_CREATIONFLAGS,
                )
            if proc.returncode != 0:
                return None
            if not tmp.is_file() or tmp.stat().st_size <= 0:
                return None
            os.replace(tmp, out)
            return out
        except Exception:
            return None
        finally:
            _unlink_quiet(tmp)

    def _ffmpeg_path(self) -> str | None:
        try:
            raw = self.bridge.read_all().get("ffmpeg")
        except SettingsError:
            raw = None
        if isinstance(raw, str) and raw.strip():
            candidate = Path(raw.strip())
            if not candidate.is_absolute():
                candidate = self.volume / candidate
            if candidate.is_file():
                return str(candidate)
        return shutil.which("ffmpeg")

    def _legacy_root(self) -> Path:
        try:
            raw = self.bridge.read_all().get("root")
        except SettingsError:
            raw = None
        if isinstance(raw, str) and raw.strip():
            root = Path(raw.strip())
            if not root.is_absolute():
                root = self.volume / root
            if root.is_dir():
                return root
        return self.volume

    def index_legacy_works(self) -> int:
        root = self._legacy_root()
        detail_db = next(
            (
                p
                for p in (root / "Data" / "DetailData.db", self.volume / "Data" / "DetailData.db")
                if p.is_file()
            ),
            None,
        )
        if detail_db is None:
            return 0
        skip_dirs = {
            os.path.normcase(os.path.abspath(self.volume / "desktop")),
            os.path.normcase(os.path.abspath(self.volume / "Cache")),
        }
        candidates: list[Path] = []
        if root.is_dir():
            for dirpath, dirnames, filenames in os.walk(root):
                if os.path.normcase(os.path.abspath(dirpath)) in skip_dirs:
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
                    media_type = data.get("作品类型") or ""
                    matches = self._match_legacy_path(data, candidates)
                    main_file = self._pick_main_file(matches, media_type)
                    if not main_file:
                        continue
                    self.store.upsert_work(
                        {
                            "aweme_id": aweme_id,
                            "title": data.get("作品描述") or "",
                            "author": data.get("账号昵称") or "",
                            "author_id": str(data.get("UID") or ""),
                            "media_type": media_type,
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
    def _pick_main_file(matches: list[Path], media_type: str = "") -> Path | None:
        media_type = (media_type or "").strip()
        prefers_video = media_type in ("视频", "实况")
        prefers_album = media_type == "图集"
        fallback: Path | None = None
        for path in matches:
            if path.is_dir():
                try:
                    entries = list(path.iterdir())
                except OSError:
                    continue
                files = sorted(
                    f for f in entries
                    if f.is_file()
                    and f.suffix.lower() in MEDIA_EXTS
                    # Covers share the folder (detail) name: "<name>.jpeg" / "<name>.webp".
                    and not (f.suffix.lower() in IMAGE_EXTS and f.stem == path.name)
                )
                if not files:
                    continue
                if prefers_video:
                    videos = [f for f in files if f.suffix.lower() in VIDEO_EXTS]
                    if videos:
                        return videos[0]
                if prefers_album:
                    images = [
                        f for f in files
                        if f.suffix.lower() in IMAGE_EXTS and _INDEX_SUFFIX.search(f.stem)
                    ]
                    if images:
                        return images[0]
                if fallback is None:
                    fallback = files[0]
            elif path.is_file():
                ext = path.suffix.lower()
                if ext not in MEDIA_EXTS:
                    continue
                # Flat layout: numbered album images are "<name>_<n>.<ext>"; a cover
                # is "<name>.<ext>" without the numeric suffix.
                if ext in IMAGE_EXTS and not _INDEX_SUFFIX.search(path.stem):
                    if fallback is None:
                        fallback = path
                    continue
                if prefers_video and ext not in VIDEO_EXTS:
                    if fallback is None:
                        fallback = path
                    continue
                if prefers_album and ext not in IMAGE_EXTS:
                    if fallback is None:
                        fallback = path
                    continue
                return path
        return fallback
