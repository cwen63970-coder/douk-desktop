import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

_TEST_VOLUME = Path(tempfile.mkdtemp(prefix="douk_desktop_test_volume_"))
os.environ.setdefault("DOUK_VOLUME", str(_TEST_VOLUME))
