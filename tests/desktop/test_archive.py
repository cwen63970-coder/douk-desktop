import sqlite3
from pathlib import Path

from PIL import Image

from src.desktop.archive import ArchiveService
from src.desktop.job_store import JobStore
from src.desktop.settings_bridge import SettingsBridge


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
