from __future__ import annotations

import argparse
import os
from pathlib import Path

__all__ = ["main", "parse_args"]


def _port(value: str) -> int:
    try:
        port = int(value)
    except ValueError:
        raise argparse.ArgumentTypeError("port must be 1-65535") from None
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError("port must be 1-65535")
    return port


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="DouK Desktop sidecar")
    parser.add_argument("--volume", required=True)
    parser.add_argument("--port", type=_port, required=True)
    parser.add_argument("--token", required=True)
    return parser.parse_args(argv)


def main(argv=None) -> None:
    args = parse_args(argv)
    volume = Path(args.volume).expanduser().resolve()
    volume.mkdir(parents=True, exist_ok=True)
    os.environ["DOUK_VOLUME"] = str(volume)

    # Upstream modules read DOUK_VOLUME at import time, so import them only
    # after the environment is configured.
    from .server import create_app
    from .service import DesktopService
    import uvicorn

    service = DesktopService(volume, token=args.token)
    app = create_app(service)
    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=args.port,
        log_level="warning",
        access_log=False,
    )
    server = uvicorn.Server(config)
    server.run()


if __name__ == "__main__":
    main()
