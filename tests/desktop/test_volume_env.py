import os
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]


def test_volume_env_override(tmp_path):
    target = tmp_path / "CustomVol"
    env = os.environ.copy()
    env["DOUK_VOLUME"] = str(target)
    env["PYTHONPATH"] = str(REPO)
    out = subprocess.check_output(
        [sys.executable, "-c", "from src.custom import VOLUME; print(VOLUME)"],
        env=env,
        cwd=str(REPO),
        text=True,
    ).strip()
    assert Path(out) == target
    assert target.is_dir()
