import asyncio

from src.application.main_terminal import TikTok
from src.desktop.engine import DesktopTikTok


def test_desktop_tiktok_captures_and_notifies(monkeypatch):
    async def fake_super(self, data, *args, **kwargs):
        return "ok"

    monkeypatch.setattr(TikTok, "download_detail_batch", fake_super)
    tk = DesktopTikTok.__new__(DesktopTikTok)
    tk.current_items = []
    seen = []
    tk.items_callback = seen.append
    result = asyncio.run(DesktopTikTok.download_detail_batch(tk, [{"id": "1"}]))
    assert result == "ok"
    assert tk.current_items == [{"id": "1"}]
    assert seen == [[{"id": "1"}]]
