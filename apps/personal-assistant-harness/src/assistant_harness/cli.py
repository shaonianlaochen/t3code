import argparse
import os
from pathlib import Path

import uvicorn

from .api import create_app
from .config import load_settings


def main():
    parser = argparse.ArgumentParser(description="Single-user assistant on localhost")
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--port", type=int, default=8787)
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("invalid port")
    os.umask(0o077)
    try:
        settings = load_settings(args.config)
    except (OSError, ValueError):
        parser.error("Cannot load settings. Check TOML, provider, model and persona IDs.")
    try:
        app = create_app(settings, args.data_dir)
    except ValueError as exc:
        parser.error(str(exc))
    uvicorn.run(
        app,
        host="127.0.0.1",
        port=args.port,
        workers=1,
        lifespan="on",
        access_log=False,
        proxy_headers=False,
    )
