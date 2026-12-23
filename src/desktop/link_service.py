from __future__ import annotations

import re
from typing import Any
from urllib.parse import urlparse

__all__ = ["LinkParseError", "LinkService"]

_URL = re.compile(r"https?://[^\s]+", re.IGNORECASE)
_TIKTOK_PROFILE_URL = re.compile(r"https?://www\.tiktok\.com/@[^\s/?#]+/?(?:\?[^\s]*)?")


class LinkParseError(ValueError):
    """Raised when pasted text is not a supported Douyin/TikTok link."""


class LinkService:
    def __init__(self, engine):
        self.engine = engine

    @staticmethod
    def detect_platform(text: str, platform: str = "auto") -> str:
        if platform in ("douyin", "tiktok"):
            return platform
        text = text or ""
        for url in _URL.findall(text):
            try:
                host = (urlparse(url).hostname or "").lower()
            except ValueError:
                continue
            if host == "tiktok.com" or host.endswith(".tiktok.com"):
                return "tiktok"
            if (
                host in ("douyin.com", "iesdouyin.com")
                or host.endswith(".douyin.com")
                or host.endswith(".iesdouyin.com")
            ):
                return "douyin"
        lowered = text.lower()
        if "tiktok" in lowered:
            return "tiktok"
        return "douyin"

    async def parse(self, text: str, platform: str = "auto") -> dict[str, Any]:
        text = (text or "").strip()
        if not text:
            raise LinkParseError("请输入链接或分享文案")
        chosen = self.detect_platform(text, platform)
        links = self.engine.links_tiktok if chosen == "tiktok" else self.engine.links
        expanded = await links.run(text, "")
        if not expanded or not str(expanded).strip():
            raise LinkParseError("未找到有效的链接")
        expanded = str(expanded).strip()
        if chosen == "douyin":
            return await self._parse_douyin(links, expanded)
        return await self._parse_tiktok(links, expanded)

    async def _parse_douyin(self, links, text: str) -> dict[str, Any]:
        # Detail first: user links carrying ?modal_id=<id> are videos upstream.
        detail_ids = links.detail(text)
        if detail_ids:
            return {"platform": "douyin", "kind": "detail", "ids": detail_ids, "url": text}
        sec_ids = links.user(text)
        if sec_ids:
            return {"platform": "douyin", "kind": "account", "sec_uid": sec_ids[0], "ids": [], "url": text}
        is_mix, ids = links.mix(text)
        if is_mix:
            if not ids:
                raise LinkParseError("合集链接解析失败")
            return {
                "platform": "douyin", "kind": "mix", "is_mix": True,
                "mix_ref": ids[0], "mix_title": "", "ids": [], "url": text,
            }
        raise LinkParseError("无法识别该抖音链接（仅支持作品、博主主页、合集）")

    async def _parse_tiktok(self, links, text: str) -> dict[str, Any]:
        # Detail first: the upstream account regex matches any /@user/... URL,
        # so calling user() first would misclassify videos and playlists.
        detail_ids = await links.detail(text)
        if detail_ids:
            return {"platform": "tiktok", "kind": "detail", "ids": detail_ids, "url": text}
        if "/playlist/" in text or "/collection/" in text:
            is_mix, ids, titles = await links.mix(text)
            if is_mix and ids:
                return {
                    "platform": "tiktok", "kind": "mix", "is_mix": True,
                    "mix_ref": ids[0], "mix_title": (titles[0] if titles else "") or "",
                    "ids": [], "url": text,
                }
        # Upstream user() matches any /@user/... URL, so only treat bare profile
        # URLs as accounts (live / short-id / non-mix collection links stay errors).
        if any(_TIKTOK_PROFILE_URL.fullmatch(url) for url in _URL.findall(text)):
            sec_ids = await links.user(text)
            if sec_ids:
                return {"platform": "tiktok", "kind": "account", "sec_uid": sec_ids[0], "ids": [], "url": text}
        raise LinkParseError("无法识别该 TikTok 链接（仅支持作品、博主主页、合集）")
