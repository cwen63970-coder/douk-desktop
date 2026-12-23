import contextlib
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
from websockets.sync.client import connect as ws_connect

REPO = Path(__file__).resolve().parents[2]


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


@contextlib.contextmanager
def _running_sidecar(tmp_path, token="tok123"):
    port = _free_port()
    volume = tmp_path / "Volume"
    proc = subprocess.Popen(
        [sys.executable, str(REPO / "sidecar_entry.py"),
         "--volume", str(volume), "--port", str(port), "--token", token],
        cwd=str(REPO),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        url = f"http://127.0.0.1:{port}/health"
        deadline = time.time() + 30
        last_error = None
        while time.time() < deadline:
            if proc.poll() is not None:
                raise AssertionError(f"sidecar exited early with code {proc.returncode}")
            try:
                r = httpx.get(url, headers={"X-Desktop-Token": token}, timeout=2)
                if r.status_code == 200:
                    assert r.json()["ok"] is True
                    break
            except Exception as exc:  # noqa: BLE001
                last_error = exc
            time.sleep(0.25)
        else:
            raise AssertionError(f"sidecar did not start: {last_error}")
        yield port, token, volume
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=10)


def test_sidecar_starts_and_serves_health(tmp_path):
    with _running_sidecar(tmp_path) as (port, token, volume):
        r = httpx.get(f"http://127.0.0.1:{port}/api/settings", headers={"X-Desktop-Token": token}, timeout=5)
        assert r.status_code == 200
        assert r.json()["_meta"]["volume"] == str(volume)


def test_sidecar_websocket_accepts_valid_token_and_rejects_wrong(tmp_path):
    with _running_sidecar(tmp_path) as (port, token, _volume):
        ws_url = f"ws://127.0.0.1:{port}/ws?token={token}"
        # Valid token: handshake succeeds and closes cleanly.
        with ws_connect(ws_url, open_timeout=5) as ws:
            ws.close()
        # After the first client disconnects, a second correct connection still works.
        with ws_connect(ws_url, open_timeout=5) as ws2:
            ws2.close()
        # Wrong token: handshake is rejected (403 from the app's close-before-accept).
        rejected = False
        try:
            with ws_connect(f"ws://127.0.0.1:{port}/ws?token=wrong-token", open_timeout=5) as ws_bad:
                ws_bad.close()
        except Exception as exc:  # noqa: BLE001
            rejected = True
            status = getattr(getattr(exc, "response", None), "status_code", None)
            if status is not None:
                assert status in (401, 403)
        assert rejected, "websocket with wrong token was not rejected"
