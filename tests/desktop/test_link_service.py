import asyncio
from types import SimpleNamespace

import pytest

from src.desktop.link_service import LinkParseError, LinkService


class FakeDouyinLinks:
    def __init__(self, *, expanded="", user=None, mix=(None, []), detail=None):
        self.expanded = expanded
        self._user = user or []
        self._mix = mix
        self._detail = detail or []

    async def run(self, text, type_=""):
        return self.expanded

    def user(self, text):
        return self._user

    def mix(self, text):
        return self._mix

    def detail(self, text):
        return self._detail


class FakeTikTokLinks:
    def __init__(self, *, expanded="", user=None, detail=None, mix=(True, [], [])):
        self.expanded = expanded
        self._user = user or []
        self._detail = detail or []
        self._mix = mix

    async def run(self, text, type_=""):
        return self.expanded

    async def user(self, text):
        return self._user

    async def detail(self, text):
        return self._detail

    async def mix(self, text):
        return self._mix


def _engine(douyin=None, tiktok=None):
    return SimpleNamespace(links=douyin or FakeDouyinLinks(), links_tiktok=tiktok or FakeTikTokLinks())


def test_detect_platform():
    assert LinkService.detect_platform("https://v.douyin.com/abc/") == "douyin"
    assert LinkService.detect_platform("https://www.tiktok.com/@a/video/1") == "tiktok"
    assert LinkService.detect_platform("https://v.douyin.com/abc/", "tiktok") == "tiktok"


def test_parse_douyin_detail_account_mix():
    async def scenario():
        links = FakeDouyinLinks(expanded="https://www.douyin.com/video/7660587505700185576", detail=["7660587505700185576"])
        svc = LinkService(_engine(douyin=links))
        out = await svc.parse("看这个 https://v.douyin.com/xyz/")
        assert out["platform"] == "douyin" and out["kind"] == "detail"
        assert out["ids"] == ["7660587505700185576"]

        svc = LinkService(_engine(douyin=FakeDouyinLinks(expanded="https://www.douyin.com/user/MS4wABC")))
        svc.engine.links._user = ["MS4wABC"]
        out = await svc.parse("https://www.douyin.com/user/MS4wABC")
        assert out["kind"] == "account" and out["sec_uid"] == "MS4wABC"

        svc = LinkService(_engine(douyin=FakeDouyinLinks(expanded="https://www.douyin.com/collection/7123", mix=(True, ["7123"]))))
        out = await svc.parse("https://www.douyin.com/collection/7123")
        assert out["kind"] == "mix" and out["mix_ref"] == "7123" and out["is_mix"] is True

    asyncio.run(scenario())


def test_parse_tiktok_detail_and_errors():
    async def scenario():
        svc = LinkService(_engine(tiktok=FakeTikTokLinks(expanded="https://www.tiktok.com/@a/video/7660587505700185576", detail=["7660587505700185576"])))
        out = await svc.parse("https://www.tiktok.com/@a/video/7660587505700185576")
        assert out["platform"] == "tiktok" and out["kind"] == "detail"
        assert out["ids"] == ["7660587505700185576"]

        svc = LinkService(_engine(douyin=FakeDouyinLinks(expanded="https://example.com/nothing")))
        with pytest.raises(LinkParseError):
            await svc.parse("https://example.com/nothing")
        with pytest.raises(LinkParseError):
            await svc.parse("   ")

    asyncio.run(scenario())
