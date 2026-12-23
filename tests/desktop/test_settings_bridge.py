import json
import os
import re
from pathlib import Path

import pytest

from src.desktop.settings_bridge import EDITABLE_SCHEMA, SettingsBridge, SettingsError


def _make_volume(tmp_path: Path) -> Path:
    data = {
        "cookie": {"sessionid_ss": "abc", "ttwid": "x"},
        "cookie_tiktok": "",
        "root": "",
        "folder_mode": True,
        "original_quality": True,
        "music": False,
        "storage_format": "sql",
        "owner_url": {"mark": "", "url": "", "uid": "", "sec_uid": "", "nickname": ""},
        "browser_info": {"impersonate": "chrome146"},
    }
    raw = json.dumps(data, ensure_ascii=False, indent=4).replace("\n", "\r\n")
    (tmp_path / "settings.json").write_bytes(b"\xef\xbb\xbf" + raw.encode("utf-8"))
    return tmp_path


def test_get_public_and_meta(tmp_path):
    volume = _make_volume(tmp_path)
    bridge = SettingsBridge(volume)
    public = bridge.get_public()
    assert public["folder_mode"] is True
    assert public["storage_format"] == "sql"
    assert public["_meta"]["has_douyin_cookie"] is True
    assert public["_meta"]["has_douyin_login"] is True
    assert public["_meta"]["has_tiktok_cookie"] is False
    assert public["_meta"]["volume"] == str(volume)


def test_update_preserves_bom_crlf_and_creates_backup(tmp_path):
    volume = _make_volume(tmp_path)
    bridge = SettingsBridge(volume)
    out = bridge.update({"music": True, "original_quality": False})
    assert out["music"] is True
    raw = (volume / "settings.json").read_bytes()
    assert raw[:3] == b"\xef\xbb\xbf"
    assert b"\r\n" in raw
    assert raw.count(b"\n") == raw.count(b"\r\n")
    saved = json.loads(raw.decode("utf-8-sig"))
    assert saved["music"] is True and saved["original_quality"] is False
    assert saved["cookie"]["sessionid_ss"] == "abc"  # untouched keys preserved
    assert (volume / "settings.json.bak").is_file()


def test_update_rejects_unknown_key_and_bad_type(tmp_path):
    bridge = SettingsBridge(_make_volume(tmp_path))
    with pytest.raises(SettingsError):
        bridge.update({"not_a_key": 1})
    with pytest.raises(SettingsError):
        bridge.update({"music": "yes"})
    with pytest.raises(SettingsError):
        bridge.update({"timeout": -1})
    with pytest.raises(SettingsError):
        bridge.update({"storage_format": "mysql"})


def test_set_cookie_parsing_and_owner_url(tmp_path):
    bridge = SettingsBridge(_make_volume(tmp_path))
    public = bridge.set_cookie("tiktok", "sessionid=tt1; sessionid_ss=tt2; foo=bar")
    assert public["_meta"]["has_tiktok_cookie"] is True
    saved = bridge.read_all()
    assert saved["cookie_tiktok"]["sessionid_ss"] == "tt2"
    with pytest.raises(SettingsError):
        bridge.set_cookie("douyin", "   ")
    public = bridge.set_owner_url("https://www.douyin.com/user/MS4wLjABAAAA_test")
    assert public["owner_url"] == "https://www.douyin.com/user/MS4wLjABAAAA_test"
    public = bridge.clear_cookie("douyin")
    assert public["_meta"]["has_douyin_cookie"] is False


def _write_json(path: Path, data) -> None:
    raw = json.dumps(data, ensure_ascii=False, indent=4).replace("\n", "\r\n")
    path.write_bytes(b"\xef\xbb\xbf" + raw.encode("utf-8"))


def test_corrupt_json_raises_and_public_returns_fallback(tmp_path):
    (tmp_path / "settings.json").write_bytes(b"\xef\xbb\xbf{not valid json")
    bridge = SettingsBridge(tmp_path)
    with pytest.raises(SettingsError):
        bridge.read_all()
    public = bridge.get_public()
    assert all(public[key] is None for key in EDITABLE_SCHEMA)
    assert public["owner_url"] == ""
    meta = public["_meta"]
    assert meta["volume"] == str(tmp_path)
    assert meta["has_douyin_cookie"] is False
    assert meta["has_douyin_login"] is False
    assert meta["has_tiktok_cookie"] is False
    assert meta["has_tiktok_login"] is False
    assert "格式错误" in meta["settings_error"]


def test_non_dict_json_is_rejected(tmp_path):
    bridge = SettingsBridge(tmp_path)
    (tmp_path / "settings.json").write_text("[1, 2, 3]", encoding="utf-8")
    with pytest.raises(SettingsError):
        bridge.read_all()
    (tmp_path / "settings.json").write_text('"scalar"', encoding="utf-8")
    with pytest.raises(SettingsError):
        bridge.read_all()


def test_invalid_utf8_raises_settings_error(tmp_path):
    (tmp_path / "settings.json").write_bytes(b"\xff\xfe\x00broken")
    bridge = SettingsBridge(tmp_path)
    with pytest.raises(SettingsError):
        bridge.read_all()


def test_update_is_atomic_and_backup_holds_previous_content(tmp_path):
    volume = _make_volume(tmp_path)
    bridge = SettingsBridge(volume)
    bridge.update({"music": True})
    assert not (volume / "settings.json.tmp").exists()
    backup = json.loads((volume / "settings.json.bak").read_bytes().decode("utf-8-sig"))
    assert backup["music"] is False
    assert backup["folder_mode"] is True


def test_write_failure_leaves_original_and_cleans_tmp(tmp_path, monkeypatch):
    volume = _make_volume(tmp_path)
    bridge = SettingsBridge(volume)
    original = (volume / "settings.json").read_bytes()

    def fail_replace(src, dst):
        raise OSError("disk full")

    monkeypatch.setattr(os, "replace", fail_replace)
    with pytest.raises(OSError):
        bridge.update({"music": True})
    assert not (volume / "settings.json.tmp").exists()
    assert (volume / "settings.json").read_bytes() == original


def test_clear_cookie_removes_backup_holding_cookie(tmp_path):
    volume = _make_volume(tmp_path)
    bridge = SettingsBridge(volume)
    public = bridge.clear_cookie("douyin")
    assert public["_meta"]["has_douyin_cookie"] is False
    assert not (volume / "settings.json.bak").exists()
    assert "sessionid_ss" not in (volume / "settings.json").read_text(encoding="utf-8-sig")


def test_empty_update_does_not_write_or_rotate_backup(tmp_path):
    volume = _make_volume(tmp_path)
    bridge = SettingsBridge(volume)
    before = (volume / "settings.json").read_bytes()
    out = bridge.update({})
    assert out["folder_mode"] is True
    assert (volume / "settings.json").read_bytes() == before
    assert not (volume / "settings.json.bak").exists()


def test_update_accepts_and_persists_cli_string_keys(tmp_path):
    volume = _make_volume(tmp_path)
    bridge = SettingsBridge(volume)
    changes = {
        "run_command": "1 2",
        "ffmpeg": r"C:\Tools\ffmpeg.exe",
        "live_qualities": "原画",
    }
    public = bridge.update(changes)
    for key, value in changes.items():
        assert public[key] == value
    saved = json.loads((volume / "settings.json").read_bytes().decode("utf-8-sig"))
    for key, value in changes.items():
        assert saved[key] == value
    # Round-trip through a fresh bridge reads them back as public settings.
    again = SettingsBridge(volume).get_public()
    for key, value in changes.items():
        assert again[key] == value


@pytest.mark.parametrize("key", ["run_command", "ffmpeg", "live_qualities"])
@pytest.mark.parametrize("bad", [1, True, ["ffmpeg"], {"path": "x"}])
def test_update_rejects_non_string_cli_keys(tmp_path, key, bad):
    bridge = SettingsBridge(_make_volume(tmp_path))
    with pytest.raises(SettingsError):
        bridge.update({key: bad})


def test_editable_keys_match_renderer():
    repo_root = Path(__file__).resolve().parents[2]
    source = (
        repo_root / "desktop" / "renderer" / "src" / "lib" / "settings.ts"
    ).read_text(encoding="utf-8")
    match = re.search(
        r"export const EDITABLE_KEYS = \[(.*?)\] as const;",
        source,
        re.DOTALL,
    )
    assert match is not None
    keys = re.findall(r'"([^"]+)"', match.group(1))
    assert len(keys) == len(set(keys))
    assert set(keys) == set(EDITABLE_SCHEMA.keys())


def test_set_owner_url_resets_derived_fields_only_on_change(tmp_path):
    volume = _make_volume(tmp_path)
    data = json.loads((volume / "settings.json").read_bytes().decode("utf-8-sig"))
    data["owner_url"] = {
        "mark": "old-mark",
        "url": "https://www.douyin.com/user/OLD",
        "uid": "1",
        "sec_uid": "sec",
        "nickname": "old-nick",
    }
    _write_json(volume / "settings.json", data)
    bridge = SettingsBridge(volume)
    bridge.set_owner_url("https://www.douyin.com/user/NEW")
    saved = bridge.read_all()["owner_url"]
    assert saved["url"] == "https://www.douyin.com/user/NEW"
    assert saved["mark"] == ""
    assert saved["uid"] == ""
    assert saved["sec_uid"] == ""
    assert saved["nickname"] == ""
    # Same URL again keeps derived metadata.
    data = bridge.read_all()
    data["owner_url"].update({"mark": "new-mark", "nickname": "new-nick"})
    _write_json(volume / "settings.json", data)
    bridge.set_owner_url("https://www.douyin.com/user/NEW")
    saved = bridge.read_all()["owner_url"]
    assert saved["mark"] == "new-mark"
    assert saved["nickname"] == "new-nick"
