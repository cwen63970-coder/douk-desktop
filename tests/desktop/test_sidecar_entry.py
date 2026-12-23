import contextlib
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx
import pytest
from websockets.exceptions import InvalidStatus
from websockets.sync.client import connect as ws_connect

from src.desktop.sidecar import parse_args

REPO = Path(__file__).resolve().parents[2]


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def _stderr_tail(fh, limit: int = 4000) -> str:
    fh.flush()
    fh.seek(0)
    return fh.read()[-limit:].decode("utf-8", errors="replace").strip()


@contextlib.contextmanager
def _running_sidecar(tmp_path, token="tok123"):
    port = _free_port()
    volume = tmp_path / "Volume"
    stderr_file = tempfile.TemporaryFile()
    proc = subprocess.Popen(
        [sys.executable, str(REPO / "sidecar_entry.py"),
         "--volume", str(volume), "--port", str(port), "--token", token],
        cwd=str(REPO),
        stdout=subprocess.DEVNULL,
        stderr=stderr_file,
    )
    try:
        url = f"http://127.0.0.1:{port}/health"
        deadline = time.time() + 30
        last_error = None
        while time.time() < deadline:
            if proc.poll() is not None:
                raise AssertionError(
                    f"sidecar exited early with code {proc.returncode}: {_stderr_tail(stderr_file)}"
                )
            try:
                r = httpx.get(url, headers={"X-Desktop-Token": token}, timeout=2)
            except (httpx.HTTPError, OSError) as exc:
                last_error = exc
            else:
                if r.status_code == 200:
                    assert r.json()["ok"] is True
                    break
                last_error = AssertionError(f"health returned HTTP {r.status_code}")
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
        stderr_file.close()


def test_sidecar_starts_and_serves_health(tmp_path):
    with _running_sidecar(tmp_path) as (port, token, volume):
        r = httpx.get(f"http://127.0.0.1:{port}/api/settings", headers={"X-Desktop-Token": token}, timeout=5)
        assert r.status_code == 200
        assert r.json()["_meta"]["volume"] == str(volume.resolve())


def test_sidecar_websocket_accepts_valid_token_and_rejects_wrong(tmp_path):
    with _running_sidecar(tmp_path) as (port, token, _volume):
        ws_url = f"ws://127.0.0.1:{port}/ws?token={token}"
        # Valid token: handshake succeeds and closes cleanly.
        with ws_connect(ws_url, open_timeout=5) as ws:
            ws.close()
        # After the first client disconnects, a second correct connection still works.
        with ws_connect(ws_url, open_timeout=5) as ws2:
            ws2.close()
        # Wrong token: the server closes before accept, so the handshake is rejected with 403.
        with pytest.raises(InvalidStatus) as excinfo:
            with ws_connect(f"ws://127.0.0.1:{port}/ws?token=wrong-token", open_timeout=5) as ws_bad:
                ws_bad.close()
        assert excinfo.value.response.status_code in (401, 403)


@pytest.mark.parametrize("port", ["0", "-1", "65536", "abc"])
def test_parse_args_rejects_out_of_range_port(port):
    with pytest.raises(SystemExit) as excinfo:
        parse_args(["--volume", "v", "--port", port, "--token", "t"])
    assert excinfo.value.code == 2
