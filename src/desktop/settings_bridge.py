from __future__ import annotations

import json
import os
import shutil
from pathlib import Path
from typing import Any

__all__ = ["ALLOWED_PLATFORMS", "EDITABLE_SCHEMA", "SettingsBridge", "SettingsError"]

EDITABLE_SCHEMA: dict[str, type] = {
    "root": str,
    "folder_name": str,
    "name_format": str,
    "desc_length": int,
    "name_length": int,
    "date_format": str,
    "split": str,
    "folder_mode": bool,
    "music": bool,
    "truncate": int,
    "storage_format": str,
    "dynamic_cover": bool,
    "static_cover": bool,
    "proxy": str,
    "proxy_tiktok": str,
    "twc_tiktok": str,
    "download": bool,
    "max_size": int,
    "chunk": int,
    "timeout": int,
    "max_retry": int,
    "max_pages": int,
    "original_quality": bool,
    "douyin_platform": bool,
    "tiktok_platform": bool,
    "run_command": str,
    "ffmpeg": str,
    "live_qualities": str,
}

ALLOWED_PLATFORMS = ("douyin", "tiktok")


class SettingsError(ValueError):
    """Invalid settings change requested by the desktop UI."""


def _parse_cookie_text(text: str) -> dict[str, str]:
    text = (text or "").strip()
    if not text:
        raise SettingsError("Cookie 内容为空")
    if text.startswith("{"):
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            raise SettingsError("Cookie JSON 格式错误") from exc
        if not isinstance(data, dict):
            raise SettingsError("Cookie JSON 必须是对象")
        result = {str(k).strip(): str(v).strip() for k, v in data.items() if str(k).strip()}
        if not result:
            raise SettingsError("Cookie 为空")
        return result
    result: dict[str, str] = {}
    for item in text.split(";"):
        item = item.strip()
        if not item or "=" not in item:
            continue
        key, value = item.split("=", 1)
        if key.strip():
            result[key.strip()] = value.strip()
    if not result:
        raise SettingsError("无法解析 Cookie")
    return result


def _cookie_map(value: Any) -> dict[str, str]:
    if isinstance(value, dict):
        return {str(k): str(v) for k, v in value.items()}
    if isinstance(value, str) and value.strip():
        try:
            return _parse_cookie_text(value)
        except SettingsError:
            return {}
    return {}


class SettingsBridge:
    def __init__(self, volume: Path):
        self.volume = Path(volume)
        self.path = self.volume / "settings.json"

    def read_all(self) -> dict[str, Any]:
        if not self.path.exists():
            return {}
        try:
            text = self.path.read_text(encoding="utf-8-sig")
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise SettingsError("settings.json 格式错误，请检查 JSON 格式") from exc
        if not text.strip():
            return {}
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            raise SettingsError("settings.json 格式错误，请检查 JSON 格式") from exc
        if not isinstance(data, dict):
            raise SettingsError("settings.json 格式错误，请检查 JSON 格式")
        return data

    def get_public(self) -> dict[str, Any]:
        try:
            raw = self.read_all()
        except SettingsError as exc:
            broken: dict[str, Any] = {key: None for key in EDITABLE_SCHEMA}
            broken["owner_url"] = ""
            broken["_meta"] = {
                "volume": str(self.volume),
                "has_douyin_cookie": False,
                "has_douyin_login": False,
                "has_tiktok_cookie": False,
                "has_tiktok_login": False,
                "settings_error": str(exc),
            }
            return broken
        out: dict[str, Any] = {key: raw.get(key) for key in EDITABLE_SCHEMA}
        douyin_cookie = _cookie_map(raw.get("cookie"))
        tiktok_cookie = _cookie_map(raw.get("cookie_tiktok"))
        owner_url = raw.get("owner_url") or {}
        out["owner_url"] = owner_url.get("url", "") if isinstance(owner_url, dict) else ""
        out["_meta"] = {
            "volume": str(self.volume),
            "has_douyin_cookie": bool(douyin_cookie),
            "has_douyin_login": bool(douyin_cookie.get("sessionid_ss") or douyin_cookie.get("sessionid")),
            "has_tiktok_cookie": bool(tiktok_cookie),
            "has_tiktok_login": bool(tiktok_cookie.get("sessionid_ss") or tiktok_cookie.get("sessionid")),
        }
        return out

    def update(self, changes: dict[str, Any]) -> dict[str, Any]:
        clean: dict[str, Any] = {}
        for key, value in (changes or {}).items():
            if key not in EDITABLE_SCHEMA:
                raise SettingsError(f"不支持修改的配置项: {key}")
            expected = EDITABLE_SCHEMA[key]
            if expected is bool:
                if not isinstance(value, bool):
                    raise SettingsError(f"{key} 需要布尔值")
            elif expected is int:
                if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                    raise SettingsError(f"{key} 需要非负整数")
            elif expected is str:
                if not isinstance(value, str):
                    raise SettingsError(f"{key} 需要字符串")
            clean[key] = value
        if "storage_format" in clean and clean["storage_format"] not in ("", "csv", "xlsx", "sql"):
            raise SettingsError("storage_format 仅支持 '' / csv / xlsx / sql")
        if not clean:
            return self.get_public()
        raw = self.read_all()
        raw.update(clean)
        self._write(raw)
        return self.get_public()

    def set_cookie(self, platform: str, text: str) -> dict[str, Any]:
        if platform not in ALLOWED_PLATFORMS:
            raise SettingsError("不支持的平台")
        parsed = _parse_cookie_text(text)
        raw = self.read_all()
        raw["cookie" if platform == "douyin" else "cookie_tiktok"] = parsed
        self._write(raw)
        return self.get_public()

    def clear_cookie(self, platform: str) -> dict[str, Any]:
        if platform not in ALLOWED_PLATFORMS:
            raise SettingsError("不支持的平台")
        raw = self.read_all()
        raw["cookie" if platform == "douyin" else "cookie_tiktok"] = ""
        self._write(raw)
        # The .bak copy made by _write still holds the session cookie in plaintext.
        try:
            self.path.with_name("settings.json.bak").unlink()
        except FileNotFoundError:
            pass
        return self.get_public()

    def set_owner_url(self, url: str) -> dict[str, Any]:
        raw = self.read_all()
        owner = raw.get("owner_url")
        if not isinstance(owner, dict):
            owner = {"mark": "", "url": "", "uid": "", "sec_uid": "", "nickname": ""}
        owner = {**owner}
        new_url = (url or "").strip()
        if owner.get("url", "") != new_url:
            for field in ("mark", "uid", "sec_uid", "nickname"):
                owner[field] = ""
        owner["url"] = new_url
        raw["owner_url"] = owner
        self._write(raw)
        return self.get_public()

    def _write(self, data: dict[str, Any]) -> None:
        self.volume.mkdir(parents=True, exist_ok=True)
        newline = "\r\n"
        if self.path.exists():
            existing = self.path.read_bytes()
            newline = "\r\n" if b"\r\n" in existing else "\n"
            shutil.copy2(self.path, self.path.with_name("settings.json.bak"))
        body = json.dumps(data, ensure_ascii=False, indent=4).replace("\n", newline)
        tmp = self.path.with_name("settings.json.tmp")
        try:
            with open(tmp, "w", encoding="utf-8-sig", newline="") as handle:
                handle.write(body)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, self.path)
        except BaseException:
            try:
                tmp.unlink()
            except OSError:
                pass
            raise
