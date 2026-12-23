import time
from pathlib import Path

import pytest
import uvicorn
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from src.desktop.link_service import LinkParseError
from src.desktop.server import create_app
from src.desktop.service import DesktopService

TOKEN = "test-token-123"
HEADERS = {"X-Desktop-Token": TOKEN}
VALID_SEC_UID = "MS4w" + "A" * 50


def _fake_parse(service, *, result=None, error=None):
    """Replace the live HTTP link parser with an in-memory stub."""
    calls = []

    async def parse(text, platform="auto"):
        calls.append((text, platform))
        if not (text or "").strip():
            raise LinkParseError("请输入链接或分享文案")
        if error is not None:
            raise error
        return result

    service.links.parse = parse
    return calls


def _client(tmp_path: Path):
    service = DesktopService(tmp_path / "Volume", token=TOKEN)
    return service, TestClient(create_app(service))


def test_token_required_and_basic_endpoints(tmp_path):
    service, client = _client(tmp_path)
    _fake_parse(
        service,
        result={
            "platform": "douyin",
            "kind": "account",
            "sec_uid": "MS4wABC",
            "ids": [],
            "url": "https://www.douyin.com/user/MS4wABC",
        },
    )
    with client:
        assert client.get("/health").status_code == 401
        r = client.get("/health", headers=HEADERS)
        assert r.status_code == 200 and r.json()["ok"] is True

        r = client.get("/api/settings", headers=HEADERS)
        assert r.status_code == 200
        body = r.json()
        assert body["_meta"]["volume"] == str(tmp_path / "Volume")
        assert body["_meta"]["has_douyin_cookie"] is False

        r = client.put("/api/settings", headers=HEADERS, json={"values": {"music": True}, "owner_url": "https://www.douyin.com/user/MS4wABC"})
        assert r.status_code == 200
        assert r.json()["music"] is True
        assert r.json()["owner_url"] == "https://www.douyin.com/user/MS4wABC"

        r = client.put("/api/settings", headers=HEADERS, json={"values": {"music": "yes"}, "owner_url": None})
        assert r.status_code == 400

        r = client.post("/api/links/parse", headers=HEADERS, json={"text": "   "})
        assert r.status_code == 400

        r = client.get("/api/archive/works", headers=HEADERS)
        assert r.status_code == 200 and r.json() == []

        r = client.get("/api/stats/today", headers=HEADERS)
        assert r.status_code == 200 and r.json() == {"saved": 0, "in_progress": 0, "needs_attention": 0}

        r = client.post("/api/favorites/likes", headers=HEADERS)
        assert r.status_code == 400


def test_cookie_endpoints(tmp_path):
    service, client = _client(tmp_path)
    with client:
        r = client.post("/api/accounts/douyin/cookie", headers=HEADERS, json={"cookie": "sessionid_ss=demo123; ttwid=demo"})
        assert r.status_code == 200
        assert r.json()["_meta"]["has_douyin_login"] is True
        r = client.delete("/api/accounts/douyin/cookie", headers=HEADERS)
        assert r.status_code == 200
        assert r.json()["_meta"]["has_douyin_cookie"] is False


def test_service_requires_token(tmp_path):
    with pytest.raises(ValueError, match="token"):
        DesktopService(tmp_path / "Volume")
    with pytest.raises(ValueError, match="token"):
        DesktopService(tmp_path / "Volume", token="")


def test_websocket_protocol_and_event_stream(tmp_path):
    service, client = _client(tmp_path)
    cfg = uvicorn.Config(client.app, host="127.0.0.1", port=0, log_level="warning", access_log=False)
    cfg.load()
    assert cfg.ws_protocol_class is not None
    with client:
        with pytest.raises(WebSocketDisconnect) as excinfo:
            with client.websocket_connect("/ws?token=wrong") as ws:
                ws.receive_json()
        assert excinfo.value.code == 4401

        event = {"type": "job.updated", "job": {"id": "j1"}}
        with client.websocket_connect(f"/ws?token={TOKEN}") as ws:
            # Accept arrives before the handler subscribes; wait for the
            # subscription so the published event cannot be dropped.
            deadline = time.monotonic() + 2
            while not service.bus._subscribers and time.monotonic() < deadline:
                time.sleep(0.005)
            assert service.bus._subscribers
            client.portal.call(service.bus.publish, event)
            assert ws.receive_json() == event

        # Closing the socket must drop the bus subscription instead of leaking it.
        deadline = time.monotonic() + 2
        while service.bus._subscribers and time.monotonic() < deadline:
            time.sleep(0.01)
        assert service.bus._subscribers == {}


def test_non_ascii_token_is_compared_as_bytes(tmp_path):
    token = "令牌-abc"
    service = DesktopService(tmp_path / "Volume", token=token)
    client = TestClient(create_app(service))
    with client:
        # Headers are ASCII-only, so a non-ASCII token arrives via the query string.
        assert client.get("/api/archive/thumb/nope", params={"token": token}).status_code == 404
        assert client.get("/api/archive/thumb/nope", params={"token": "令牌-xyz"}).status_code == 401


def test_auth_and_route_errors(tmp_path):
    service, client = _client(tmp_path)
    with client:
        assert client.get("/api/jobs").status_code == 401
        assert client.get("/api/jobs", headers=HEADERS).json() == []
        assert client.get("/api/jobs/nope", headers=HEADERS).status_code == 404
        assert client.post("/api/jobs/nope/cancel", headers=HEADERS).status_code == 404
        assert client.post("/api/jobs/nope/retry", headers=HEADERS).status_code == 400
        assert client.get("/api/archive/works/nope", headers=HEADERS).status_code == 404
        assert client.get("/api/archive/thumb/nope").status_code == 401
        assert client.get("/api/archive/thumb/nope?token=wrong").status_code == 401
        assert client.get(f"/api/archive/thumb/nope?token={TOKEN}").status_code == 404


def test_favorites_owner_validation(tmp_path):
    service, client = _client(tmp_path)
    calls = _fake_parse(
        service,
        result={"platform": "douyin", "kind": "account", "sec_uid": "MS4wABC", "ids": [], "url": "x"},
    )
    with client:
        # No owner_url configured yet: rejected before any link parsing.
        r = client.post("/api/favorites/likes", headers=HEADERS)
        assert r.status_code == 400 and "owner_url" in r.json()["detail"]
        assert calls == []

        service.bridge.set_owner_url("https://www.douyin.com/user/MS4wABC")
        r = client.post("/api/favorites/likes", headers=HEADERS)
        assert r.status_code == 400
        assert calls == [("https://www.douyin.com/user/MS4wABC", "douyin")]


def test_favorites_owner_parse_error_is_400(tmp_path):
    service, client = _client(tmp_path)
    _fake_parse(service, error=LinkParseError("无法识别该抖音链接"))
    service.bridge.set_owner_url("https://www.douyin.com/user/broken")
    with client:
        r = client.post("/api/favorites/collection", headers=HEADERS)
        assert r.status_code == 400 and "无法识别" in r.json()["detail"]


@pytest.mark.parametrize(
    ("path", "kind", "source_text", "options"),
    [
        ("/api/favorites/likes", "account", "favorites:likes", {"tab": "favorite"}),
        ("/api/favorites/collection", "collection", "favorites:collection", {}),
    ],
)
def test_favorites_valid_owner_submits_job(tmp_path, path, kind, source_text, options):
    service, client = _client(tmp_path)
    _fake_parse(
        service,
        result={"platform": "douyin", "kind": "account", "sec_uid": VALID_SEC_UID, "ids": [], "url": "x"},
    )
    service.bridge.set_owner_url(f"https://www.douyin.com/user/{VALID_SEC_UID}")
    submitted = []

    async def fake_submit(*args):
        submitted.append(args)
        return {"id": "j1"}

    service.jobs.submit_job = fake_submit
    with client:
        r = client.post(path, headers=HEADERS)
        assert r.status_code == 200 and r.json() == {"id": "j1"}
    assert submitted == [(kind, "douyin", source_text, {"sec_uid": VALID_SEC_UID}, options)]


def test_busy_guard_returns_409(tmp_path):
    service, client = _client(tmp_path)
    with client:
        service.jobs.is_busy = lambda: True
        assert client.put("/api/settings", headers=HEADERS, json={"values": {"music": True}}).status_code == 409
        assert client.post("/api/accounts/douyin/cookie", headers=HEADERS, json={"cookie": "a=b"}).status_code == 409
        assert client.delete("/api/accounts/douyin/cookie", headers=HEADERS).status_code == 409
        assert service.bridge.get_public()["music"] is False


def test_list_collects_returns_items_and_maps_failures_to_400(tmp_path):
    service, client = _client(tmp_path)

    async def fake_collects():
        return [{"id": "c1", "name": "默认收藏夹"}]

    service.engine.get_collects_list = fake_collects
    with client:
        r = client.get("/api/favorites/collects", headers=HEADERS)
        assert r.status_code == 200
        assert r.json() == [{"id": "c1", "name": "默认收藏夹"}]

        async def broken_collects():
            raise RuntimeError("获取收藏夹列表失败，请检查抖音登录 Cookie 或网络")

        service.engine.get_collects_list = broken_collects
        r = client.get("/api/favorites/collects", headers=HEADERS)
        assert r.status_code == 400
        assert "获取收藏夹列表失败" in r.json()["detail"]


def test_settings_noop_skips_engine_reload(tmp_path):
    service, client = _client(tmp_path)
    reloads = []

    async def fake_reload():
        reloads.append(1)

    service.engine.reload = fake_reload
    with client:
        reloads.clear()  # engine.start() reloads once during lifespan startup
        r = client.put("/api/settings", headers=HEADERS, json={"values": {}, "owner_url": None})
        assert r.status_code == 200
        assert reloads == []
        r = client.put("/api/settings", headers=HEADERS, json={"values": {"music": True}})
        assert r.status_code == 200 and r.json()["music"] is True
        assert reloads == [1]
