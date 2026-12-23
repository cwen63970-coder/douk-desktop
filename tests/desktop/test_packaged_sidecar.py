import os
import socket
import subprocess
import time
from pathlib import Path

import httpx
import pytest

REPO = Path(__file__).resolve().parents[2]
EXE = REPO.parent / "build" / "sidecar" / "DouK-Sidecar.exe"

pytestmark = pytest.mark.skipif(not EXE.is_file(), reason="sidecar exe not built yet")


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def test_packaged_sidecar_health(tmp_path):
    port = _free_port()
    token = "tokpkg"
    volume = tmp_path / "Volume"
    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    proc = subprocess.Popen(
        [str(EXE), "--volume", str(volume), "--port", str(port), "--token", token],
        cwd=str(EXE.parent),
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        deadline = time.time() + 45
        last_error = None
        while time.time() < deadline:
            try:
                r = httpx.get(f"http://127.0.0.1:{port}/health", headers={"X-Desktop-Token": token}, timeout=2)
                if r.status_code == 200:
                    assert r.json()["ok"] is True
                    assert volume.is_dir()
                    break
            except Exception as exc:  # noqa: BLE001
                last_error = exc
            time.sleep(0.25)
        else:
            raise AssertionError(f"packaged sidecar did not start: {last_error}")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
