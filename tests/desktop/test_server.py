from pathlib import Path

from fastapi.testclient import TestClient

from src.desktop.server import create_app
from src.desktop.service import DesktopService

HEADERS = {"X-Desktop-Token": "test-token-123"}


def _client(tmp_path: Path):
    service = DesktopService(tmp_path / "Volume", token="test-token-123")
    return service, TestClient(create_app(service))


def test_token_required_and_basic_endpoints(tmp_path):
    service, client = _client(tmp_path)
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
