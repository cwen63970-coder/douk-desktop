import json
from pathlib import Path

import pytest

from src.desktop.settings_bridge import SettingsBridge, SettingsError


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
