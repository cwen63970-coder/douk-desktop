import json
import os
import sqlite3
import subprocess
import types
from pathlib import Path

import pytest
from PIL import Image

from src.desktop import archive as archive_module
from src.desktop.archive import ArchiveService
from src.desktop.job_store import JobStore
from src.desktop.settings_bridge import SettingsBridge

_TABLE = '"UID1_作者_发布作品"'
_CREATE_SQL = (
    f"CREATE TABLE {_TABLE} (作品类型 TEXT, 采集时间 TEXT, UID TEXT, SEC_UID TEXT, "
    "作品ID TEXT, 作品描述 TEXT, 发布时间 TEXT, 账号昵称 TEXT)"
)
_INSERT_SQL = f"INSERT INTO {_TABLE} VALUES (?,?,?,?,?,?,?,?)"


def _make_detail_db(db_path: Path, rows: list[tuple]) -> None:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(db_path)
    db.execute(_CREATE_SQL)
    db.executemany(_INSERT_SQL, rows)
    db.commit()
    db.close()


def _write_settings(vol: Path, data: dict) -> None:
    vol.mkdir(parents=True, exist_ok=True)
    (vol / "settings.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def _install_ffmpeg_stub(monkeypatch, vol: Path, tmp_path: Path, behavior: str):
    """Configure a settings ffmpeg path and stub subprocess.run with the given behavior."""
    stub = tmp_path / "ffmpeg-stub.exe"
    stub.write_bytes(b"stub")
    _write_settings(vol, {"ffmpeg": str(stub)})
    calls: list[tuple[list[str], dict]] = []

    def fake_run(cmd, **kwargs):
        calls.append((list(cmd), kwargs))
        out = Path(cmd[-1])
        if behavior == "ok":
            out.write_bytes(b"fake-jpeg-bytes")
            return subprocess.CompletedProcess(cmd, 0)
        out.write_bytes(b"partial")
        if behavior == "timeout":
            raise subprocess.TimeoutExpired(cmd, kwargs.get("timeout", 30))
        return subprocess.CompletedProcess(cmd, 1)

    monkeypatch.setattr(archive_module, "subprocess", types.SimpleNamespace(run=fake_run))
    return stub, calls


def _make_volume(tmp_path: Path) -> Path:
    vol = tmp_path / "Volume"
    (vol / "Data").mkdir(parents=True)
    db = sqlite3.connect(vol / "Data" / "DetailData.db")
    db.execute(
        'CREATE TABLE "UID1_作者_发布作品" (作品类型 TEXT, 采集时间 TEXT, UID TEXT, SEC_UID TEXT, 作品ID TEXT, 作品描述 TEXT, 发布时间 TEXT, 账号昵称 TEXT)'
    )
    db.execute(
        'INSERT INTO "UID1_作者_发布作品" VALUES (?,?,?,?,?,?,?,?)',
        ("图集", "2026-01-03 00:00:00", "1", "MS4w", "1234567890123456789", "测试作品描述", "2026-01-02 03:04:05", "作者"),
    )
    db.execute(
        'INSERT INTO "UID1_作者_发布作品" VALUES (?,?,?,?,?,?,?,?)',
        ("图集", "2026-01-03 00:00:00", "1", "MS4w", "9999999999999999999", "找不到文件", "2025-01-01 00:00:00", "作者"),
    )
    db.commit()
    db.close()
    folder = vol / "UID1_作者_发布作品" / "2026-01-02 03.04.05-图集-作者-测试作品描述"
    folder.mkdir(parents=True)
    img = Image.new("RGB", (640, 960), (220, 120, 160))
    img.save(folder / "2026-01-02 03.04.05-图集-作者-测试作品描述_1.jpg", "JPEG")
    return vol


def test_index_legacy_works_and_thumbnail(tmp_path):
    vol = _make_volume(tmp_path)
    store = JobStore(vol / "desktop" / "jobs.db")
    archive = ArchiveService(store, SettingsBridge(vol))
    assert archive.index_legacy_works() == 1
    works = archive.list_works()
    assert len(works) == 1
    work = works[0]
    assert work["aweme_id"] == "1234567890123456789"
    assert work["title"] == "测试作品描述"
    assert work["media_type"] == "图集"
    assert Path(work["file_path"]).is_file()
    thumb = archive.ensure_thumb(work["aweme_id"])
    assert thumb is not None and thumb.is_file() and thumb.suffix == ".webp"
    assert archive.ensure_thumb("missing") is None
    # 再跑一次不会重复计数
    assert archive.index_legacy_works() == 0
    store.close()


def test_mov_video_picked_and_thumbnail_uses_ffmpeg(tmp_path, monkeypatch):
    vol = tmp_path / "Volume"
    _make_detail_db(
        vol / "Data" / "DetailData.db",
        [("视频", "2026-01-03 00:00:00", "1", "MS4w", "111", "甜心羊总视频", "2026-01-02 03:04:05", "作者")],
    )
    name = "2026-01-02 03.04.05-视频-作者-甜心羊总视频"
    folder = vol / "UID1_作者_发布作品" / name
    folder.mkdir(parents=True)
    video = folder / f"{name}.mov"
    video.write_bytes(b"mov-bytes")
    # 同名静态封面和动态封面（stem 与文件夹名相同）不能被当成主文件
    Image.new("RGB", (64, 64), (10, 20, 30)).save(folder / f"{name}.jpeg", "JPEG")
    Image.new("RGB", (64, 64), (10, 20, 30)).save(folder / f"{name}.webp", "WEBP")
    stub, calls = _install_ffmpeg_stub(monkeypatch, vol, tmp_path, "ok")

    store = JobStore(vol / "desktop" / "jobs.db")
    archive = ArchiveService(store, SettingsBridge(vol))
    assert archive.index_legacy_works() == 1
    work = archive.get_work("111")
    assert work["file_format"] == "mov"
    assert Path(work["file_path"]) == video

    thumb = archive.ensure_thumb("111")
    assert thumb is not None and thumb.is_file() and thumb.suffix == ".jpg"
    assert thumb.name == "111_0.jpg"
    assert len(calls) == 1
    cmd, kwargs = calls[0]
    assert cmd[0] == str(stub)
    assert str(video) in cmd
    # ffmpeg 写入临时文件（保留 .jpg 扩展名供 muxer 推断格式）
    assert Path(cmd[-1]).name == ".111_0.tmp.jpg"
    assert kwargs["timeout"] == 30
    assert kwargs["creationflags"] == (subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)

    # mtime 缓存命中：第二次不再调用 ffmpeg
    assert archive.ensure_thumb("111") == thumb
    assert len(calls) == 1
    store.close()


@pytest.mark.parametrize("behavior", ["fail", "timeout"])
def test_video_thumbnail_failure_cleans_up_tmp(tmp_path, monkeypatch, behavior):
    vol = tmp_path / "Volume"
    src = vol / "clips" / "clip.mov"
    src.parent.mkdir(parents=True)
    src.write_bytes(b"mov-bytes")
    stub, calls = _install_ffmpeg_stub(monkeypatch, vol, tmp_path, behavior)

    store = JobStore(vol / "desktop" / "jobs.db")
    store.upsert_work(
        {
            "aweme_id": "222",
            "title": "失败视频",
            "media_type": "视频",
            "file_path": str(src),
            "file_format": "mov",
            "is_original": 0,
            "source_job_id": "legacy",
        }
    )
    archive = ArchiveService(store, SettingsBridge(vol))
    assert archive.ensure_thumb("222") is None
    thumbs = vol / "desktop" / "thumbs"
    assert not (thumbs / "222_0.jpg").exists()
    assert list(thumbs.iterdir()) == []
    assert len(calls) == 1
    store.close()


def test_video_thumbnail_missing_ffmpeg_returns_none(tmp_path, monkeypatch):
    vol = tmp_path / "Volume"
    src = vol / "clips" / "clip.mp4"
    src.parent.mkdir(parents=True)
    src.write_bytes(b"mp4-bytes")
    monkeypatch.setattr(
        archive_module, "shutil", types.SimpleNamespace(which=lambda name: None)
    )

    store = JobStore(vol / "desktop" / "jobs.db")
    store.upsert_work({"aweme_id": "333", "file_path": str(src), "file_format": "mp4"})
    archive = ArchiveService(store, SettingsBridge(vol))
    assert archive.ensure_thumb("333") is None
    thumbs = vol / "desktop" / "thumbs"
    assert not thumbs.exists() or list(thumbs.iterdir()) == []
    store.close()


def test_ffmpeg_setting_falls_back_to_which(tmp_path, monkeypatch):
    vol = tmp_path / "Volume"
    _write_settings(vol, {"ffmpeg": str(tmp_path / "missing-ffmpeg.exe")})
    src = vol / "clips" / "clip.mp4"
    src.parent.mkdir(parents=True)
    src.write_bytes(b"mp4-bytes")
    calls = []

    def fake_run(cmd, **kwargs):
        calls.append(list(cmd))
        Path(cmd[-1]).write_bytes(b"fake-jpeg-bytes")
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(archive_module, "subprocess", types.SimpleNamespace(run=fake_run))
    monkeypatch.setattr(
        archive_module,
        "shutil",
        types.SimpleNamespace(which=lambda name: "/fake/ffmpeg" if name == "ffmpeg" else None),
    )

    store = JobStore(vol / "desktop" / "jobs.db")
    store.upsert_work({"aweme_id": "334", "file_path": str(src), "file_format": "mp4"})
    archive = ArchiveService(store, SettingsBridge(vol))
    thumb = archive.ensure_thumb("334")
    assert thumb is not None and thumb.is_file()
    assert calls and calls[0][0] == "/fake/ffmpeg"
    store.close()


def test_thumbnail_cache_reuse_and_invalid_inputs(tmp_path):
    vol = _make_volume(tmp_path)
    store = JobStore(vol / "desktop" / "jobs.db")
    archive = ArchiveService(store, SettingsBridge(vol))
    assert archive.index_legacy_works() == 1
    aweme_id = "1234567890123456789"
    first = archive.ensure_thumb(aweme_id)
    assert first is not None and first.is_file()
    mtime = first.stat().st_mtime_ns
    second = archive.ensure_thumb(aweme_id)
    assert second == first and second.stat().st_mtime_ns == mtime
    for bad in ("", "missing", "../123", "a/b", "a\\b"):
        assert archive.ensure_thumb(bad) is None
    assert archive.ensure_thumb(aweme_id, index=-1) is None
    assert archive.ensure_thumb(aweme_id, index="nope") is None
    assert archive.ensure_thumb(aweme_id, index=True) is None
    assert archive.ensure_thumb(aweme_id, index=1).name == f"{aweme_id}_1.webp"
    store.close()


def test_thumb_locks_are_shared_per_key():
    assert archive_module._thumb_lock("x", 0) is archive_module._thumb_lock("x", 0)
    assert archive_module._thumb_lock("x", 0) is not archive_module._thumb_lock("x", 1)


def test_index_legacy_works_resolves_detail_db_under_custom_root(tmp_path):
    root = tmp_path / "CustomRoot"
    vol = tmp_path / "Volume"
    _make_detail_db(
        root / "Data" / "DetailData.db",
        [("图集", "2026-02-01 00:00:00", "2", "MS4w", "444", "自定义根目录作品", "2026-01-31 10:00:00", "作者乙")],
    )
    name = "2026-01-31 10.00.00-图集-作者乙-自定义根目录作品"
    folder = root / "UID2_作者乙_发布作品" / name
    folder.mkdir(parents=True)
    Image.new("RGB", (100, 100), (1, 2, 3)).save(folder / f"{name}_1.jpg", "JPEG")
    _write_settings(vol, {"root": str(root)})

    store = JobStore(vol / "desktop" / "jobs.db")
    archive = ArchiveService(store, SettingsBridge(vol))
    assert archive.index_legacy_works() == 1
    work = archive.get_work("444")
    assert work is not None
    assert Path(work["file_path"]) == folder / f"{name}_1.jpg"
    store.close()


def test_index_legacy_works_falls_back_to_volume_db_for_custom_root(tmp_path):
    vol = tmp_path / "Volume"
    _make_detail_db(
        vol / "Data" / "DetailData.db",
        [("图集", "2026-03-02 00:00:00", "3", "MS4w", "555", "跨目录作品", "2026-03-01 05:06:07", "作者丙")],
    )
    root = tmp_path / "CustomRoot"
    name = "2026-03-01 05.06.07-图集-作者丙-跨目录作品"
    folder = root / "UID3_作者丙_发布作品" / name
    folder.mkdir(parents=True)
    Image.new("RGB", (100, 100), (4, 5, 6)).save(folder / f"{name}_1.jpg", "JPEG")
    _write_settings(vol, {"root": str(root)})

    store = JobStore(vol / "desktop" / "jobs.db")
    archive = ArchiveService(store, SettingsBridge(vol))
    assert archive.index_legacy_works() == 1
    work = archive.get_work("555")
    assert work is not None
    assert Path(work["file_path"]) == folder / f"{name}_1.jpg"
    store.close()


def test_index_legacy_works_invalid_root_falls_back_to_volume(tmp_path):
    vol = _make_volume(tmp_path)
    _write_settings(vol, {"root": str(tmp_path / "no-such-dir")})
    store = JobStore(vol / "desktop" / "jobs.db")
    archive = ArchiveService(store, SettingsBridge(vol))
    assert archive.index_legacy_works() == 1
    assert archive.get_work("1234567890123456789") is not None
    store.close()


def test_index_legacy_works_with_corrupt_settings_uses_volume(tmp_path):
    vol = _make_volume(tmp_path)
    (vol / "settings.json").write_text("{not json", encoding="utf-8")
    store = JobStore(vol / "desktop" / "jobs.db")
    archive = ArchiveService(store, SettingsBridge(vol))
    assert archive.index_legacy_works() == 1
    assert archive.get_work("1234567890123456789") is not None
    store.close()


def test_index_legacy_works_skips_desktop_and_cache_dirs(tmp_path):
    vol = tmp_path / "Volume"
    _make_detail_db(
        vol / "Data" / "DetailData.db",
        [
            ("图集", "2026-01-03 00:00:00", "1", "MS4w", "901", "桌面里的假作品", "2026-01-02 03:04:05", "作者"),
            ("图集", "2026-01-03 00:00:00", "1", "MS4w", "902", "缓存里的假作品", "2026-01-04 03:04:05", "作者"),
        ],
    )
    desktop_name = "2026-01-02 03.04.05-图集-作者-桌面里的假作品"
    desktop_folder = vol / "desktop" / desktop_name
    desktop_folder.mkdir(parents=True)
    Image.new("RGB", (32, 32)).save(desktop_folder / f"{desktop_name}_1.jpg", "JPEG")
    cache_name = "2026-01-04 03.04.05-图集-作者-缓存里的假作品"
    (vol / "Cache").mkdir(parents=True)
    Image.new("RGB", (32, 32)).save(vol / "Cache" / f"{cache_name}_1.jpg", "JPEG")

    store = JobStore(vol / "desktop" / "jobs.db")
    archive = ArchiveService(store, SettingsBridge(vol))
    assert archive.index_legacy_works() == 0
    store.close()


def test_pick_main_file_prefers_video_and_skips_covers(tmp_path):
    name = "2026-01-02 03.04.05-视频-作者-描述"
    folder = tmp_path / name
    folder.mkdir()
    (folder / f"{name}.jpg").write_bytes(b"cover")
    (folder / f"{name}.webp").write_bytes(b"dynamic")
    (folder / f"{name}.mov").write_bytes(b"video")
    assert ArchiveService._pick_main_file([folder], "视频") == folder / f"{name}.mov"
    assert ArchiveService._pick_main_file([folder], "") == folder / f"{name}.mov"


def test_pick_main_file_prefers_numbered_album_images(tmp_path):
    name = "2026-01-02 03.04.05-图集-作者-描述"
    folder = tmp_path / name
    folder.mkdir()
    (folder / f"{name}.jpeg").write_bytes(b"cover")
    (folder / f"{name}.webp").write_bytes(b"dynamic")
    (folder / f"{name}_2.png").write_bytes(b"img2")
    (folder / f"{name}_1.jpg").write_bytes(b"img1")
    assert ArchiveService._pick_main_file([folder], "图集") == folder / f"{name}_1.jpg"


def test_pick_main_file_flat_layout_skips_cover(tmp_path):
    name = "2026-01-02 03.04.05-图集-作者-描述"
    root = tmp_path / "UID1_作者_发布作品"
    root.mkdir()
    cover = root / f"{name}.jpeg"
    cover.write_bytes(b"cover")
    img = root / f"{name}_1.jpg"
    img.write_bytes(b"img")
    assert ArchiveService._pick_main_file([cover, img], "图集") == img
    assert ArchiveService._pick_main_file([img, cover], "图集") == img
