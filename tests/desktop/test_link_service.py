import asyncio
import re
from types import SimpleNamespace
from urllib.parse import unquote

import pytest

from src.desktop.link_service import LinkParseError, LinkService


class FakeDouyinLinks:
    """Mimics upstream Extractor regex extraction on the expanded text."""

    _user = re.compile(r"https?://www\.douyin\.com/user/([A-Za-z0-9_-]+)")
    _detail = re.compile(r"https?://www\.douyin\.com/(?:video|note|slides)/(\d{19})")
    _modal = re.compile(r"\bmodal_id=(\d{19})\b")
    _mix = re.compile(r"https?://www\.douyin\.com/collection/(\d{19})")

    def __init__(self, *, expanded=""):
        self.expanded = expanded
        self.calls = []

    async def run(self, text, type_=""):
        self.calls.append(("run", text))
        return self.expanded

    def user(self, text):
        self.calls.append(("user", text))
        return self._user.findall(text)

    def mix(self, text):
        self.calls.append(("mix", text))
        detail = self._detail.findall(text) + self._modal.findall(text)
        if detail:
            return False, detail
        ids = self._mix.findall(text)
        return (True, ids) if ids else (None, [])

    def detail(self, text):
        self.calls.append(("detail", text))
        return self._detail.findall(text) + self._modal.findall(text)


class FakeTikTokLinks:
    """Mimics upstream ExtractorTikTok (async; account lookup only for bare profile URLs)."""

    _profile = re.compile(r"https?://www\.tiktok\.com/@[^\s/?#]+/?(?:\?[^\s]*)?")
    _detail = re.compile(r"https?://www\.tiktok\.com/@[^\s/]+/(?:video|photo)/(\d{19})")
    _mix = re.compile(r"https?://www\.tiktok\.com/@\S+/(?:playlist|collection)/(.+?)-(\d{19})")

    def __init__(self, *, expanded="", sec_uid="TT_SEC_UID"):
        self.expanded = expanded
        self.sec_uid = sec_uid
        self.calls = []

    async def run(self, text, type_=""):
        self.calls.append(("run", text))
        return self.expanded

    async def user(self, text):
        self.calls.append(("user", text))
        tokens = re.findall(r"https?://\S+", text)
        return [self.sec_uid] if any(self._profile.fullmatch(t) for t in tokens) else []

    async def detail(self, text):
        self.calls.append(("detail", text))
        return self._detail.findall(text)

    async def mix(self, text):
        self.calls.append(("mix", text))
        ids = [m.group(1) for m in self._detail.finditer(text)]
        titles = [None for _ in ids]
        for m in self._mix.finditer(text):
            ids.append(m.group(2))
            titles.append(unquote(m.group(1)))
        return True, ids, titles


def _engine(douyin=None, tiktok=None):
    return SimpleNamespace(links=douyin or FakeDouyinLinks(), links_tiktok=tiktok or FakeTikTokLinks())


def _call_names(links):
    return [name for name, _ in links.calls]


def test_detect_platform():
    assert LinkService.detect_platform("https://v.douyin.com/abc/") == "douyin"
    assert LinkService.detect_platform("https://www.tiktok.com/@a/video/1") == "tiktok"
    assert LinkService.detect_platform("https://vm.tiktok.com/ZMabc/") == "tiktok"
    assert LinkService.detect_platform("https://www.iesdouyin.com/share/user/abc") == "douyin"
    # explicit platform overrides URL detection
    assert LinkService.detect_platform("https://v.douyin.com/abc/", "tiktok") == "tiktok"
    assert LinkService.detect_platform("https://www.tiktok.com/@a/video/1", "douyin") == "douyin"
    # URL host wins over mentions of the other platform in the caption
    assert LinkService.detect_platform("搬运自TikTok https://v.douyin.com/abc/") == "douyin"
    assert LinkService.detect_platform("搬运自抖音 https://vm.tiktok.com/ZMabc/") == "tiktok"
    assert LinkService.detect_platform("https://v.douyin.com/abc/ https://vm.tiktok.com/xyz/") == "douyin"
    assert LinkService.detect_platform("https://vm.tiktok.com/xyz/ https://v.douyin.com/abc/") == "tiktok"
    # keyword fallback when no recognized URL is present
    assert LinkService.detect_platform("TikTok 热门视频") == "tiktok"
    assert LinkService.detect_platform("抖音 热门视频 https://example.com/x") == "douyin"
    assert LinkService.detect_platform("随便一段文字") == "douyin"


def test_parse_douyin_detail_account_mix():
    async def scenario():
        links = FakeDouyinLinks(expanded="https://www.douyin.com/video/7660587505700185576")
        svc = LinkService(_engine(douyin=links))
        out = await svc.parse("看这个 https://v.douyin.com/xyz/")
        assert out["platform"] == "douyin" and out["kind"] == "detail"
        assert out["ids"] == ["7660587505700185576"]

        # user link carrying modal_id is a video detail, not an account
        modal_url = "https://www.douyin.com/user/MS4wABC?modal_id=7660587505700185576"
        svc = LinkService(_engine(douyin=FakeDouyinLinks(expanded=modal_url)))
        out = await svc.parse(modal_url)
        assert out["kind"] == "detail" and out["ids"] == ["7660587505700185576"]

        svc = LinkService(_engine(douyin=FakeDouyinLinks(expanded="https://www.douyin.com/user/MS4wABC")))
        out = await svc.parse("https://www.douyin.com/user/MS4wABC")
        assert out["kind"] == "account" and out["sec_uid"] == "MS4wABC"
        assert out["ids"] == []

        mix_url = "https://www.douyin.com/collection/7123456789012345678"
        svc = LinkService(_engine(douyin=FakeDouyinLinks(expanded=mix_url)))
        out = await svc.parse(mix_url)
        assert out["kind"] == "mix" and out["mix_ref"] == "7123456789012345678" and out["is_mix"] is True
        assert out["ids"] == []

    asyncio.run(scenario())


def test_parse_tiktok_detail_playlist_account():
    async def scenario():
        video_url = "https://www.tiktok.com/@a/video/7660587505700185576"
        links = FakeTikTokLinks(expanded=video_url, sec_uid="MS4wTTA")
        out = await LinkService(_engine(tiktok=links)).parse(video_url)
        assert out["platform"] == "tiktok" and out["kind"] == "detail"
        assert out["ids"] == ["7660587505700185576"]
        # no profile HTML fetch (user) or mix probe before classifying a video
        assert _call_names(links) == ["run", "detail"]

        photo_url = "https://www.tiktok.com/@a/photo/7660587505700185577"
        out = await LinkService(_engine(tiktok=FakeTikTokLinks(expanded=photo_url))).parse(photo_url)
        assert out["kind"] == "detail" and out["ids"] == ["7660587505700185577"]

        playlist_url = "https://www.tiktok.com/@a/playlist/My%20Mix-7123456789012345678"
        links = FakeTikTokLinks(expanded=playlist_url)
        out = await LinkService(_engine(tiktok=links)).parse(playlist_url)
        assert out["kind"] == "mix" and out["is_mix"] is True
        assert out["mix_ref"] == "7123456789012345678"
        assert out["mix_title"] == "My Mix"
        assert _call_names(links) == ["run", "detail", "mix"]

        for profile_url in ("https://www.tiktok.com/@a", "https://www.tiktok.com/@a/"):
            links = FakeTikTokLinks(expanded=profile_url, sec_uid="MS4wTTA")
            out = await LinkService(_engine(tiktok=links)).parse(profile_url)
            assert out["kind"] == "account" and out["sec_uid"] == "MS4wTTA"
            assert out["ids"] == []
            assert "mix" not in _call_names(links)

    asyncio.run(scenario())


def test_parse_tiktok_rejects_non_profile_paths():
    async def scenario():
        for url in (
            "https://www.tiktok.com/@a/live",
            "https://www.tiktok.com/@a/video/12345",
            "https://www.tiktok.com/@a/collection/name",
        ):
            links = FakeTikTokLinks(expanded=url)
            with pytest.raises(LinkParseError, match="无法识别该 TikTok 链接"):
                await LinkService(_engine(tiktok=links)).parse(url)
            assert "user" not in _call_names(links)

        # bare profile URLs (with query string) are still accounts
        for url in (
            "https://www.tiktok.com/@a?is_from_webapp=1",
            "https://www.tiktok.com/@a/?lang=en",
        ):
            links = FakeTikTokLinks(expanded=url, sec_uid="MS4wTTA")
            out = await LinkService(_engine(tiktok=links)).parse(url)
            assert out["kind"] == "account" and out["sec_uid"] == "MS4wTTA"
            assert "user" in _call_names(links)

    asyncio.run(scenario())


def test_parse_errors():
    async def scenario():
        svc = LinkService(_engine(douyin=FakeDouyinLinks(expanded="https://example.com/nothing")))
        with pytest.raises(LinkParseError):
            await svc.parse("https://example.com/nothing")
        with pytest.raises(LinkParseError):
            await svc.parse("   ")
        svc = LinkService(_engine(douyin=FakeDouyinLinks(expanded="")))
        with pytest.raises(LinkParseError, match="未找到有效的链接"):
            await svc.parse("https://v.douyin.com/empty/")

        svc = LinkService(_engine(tiktok=FakeTikTokLinks(expanded="https://example.com/nothing")))
        with pytest.raises(LinkParseError):
            await svc.parse("https://example.com/nothing", "tiktok")

    asyncio.run(scenario())
