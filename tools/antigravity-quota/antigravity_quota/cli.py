"""CLI entry point with separate `refresh`, `serve`, and `show` subcommands."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import signal
import sys
import threading
from typing import Sequence

from . import (
    DEFAULT_ACCOUNT_ID,
    DEFAULT_ACCOUNT_LABEL,
    DEFAULT_HOST,
    DEFAULT_PORT,
    DEFAULT_PROVIDER_INSTANCE_ID,
    DEFAULT_STALE_AFTER_MINS,
)
from .models import CacheError, QuotaError, validate_provider_instance_id

DEFAULT_CACHE_PATH = Path.home() / ".cache" / "antigravity-quota" / "snapshot.json"


def _default_cache_path() -> Path:
    env_val = os.environ.get("ANTIGRAVITY_QUOTA_CACHE")
    if env_val and env_val.strip():
        return Path(env_val.strip()).expanduser()
    return DEFAULT_CACHE_PATH


def _load_bearer_token(token_file: str | None) -> str | None:
    if token_file:
        text = Path(token_file).expanduser().read_text(encoding="utf-8").strip()
        return text or None
    env_token = os.environ.get("ANTIGRAVITY_QUOTA_BEARER_TOKEN", "").strip()
    return env_token or None


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="antigravity-quota",
        description=(
            "Manual-refresh Antigravity quota cache and read-only T3 HTTP quota source (v1)."
        ),
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    refresh_p = subparsers.add_parser(
        "refresh",
        help="Manually invoke official `agy -p /usage --output-format json` and update the cache.",
    )
    refresh_p.add_argument(
        "--cache",
        type=Path,
        default=_default_cache_path(),
        help="Path to the normalized non-secret quota cache JSON file.",
    )
    refresh_p.add_argument(
        "--agy-bin",
        default=os.environ.get("ANTIGRAVITY_QUOTA_AGY_BIN", "agy"),
        help="Path or executable name for the official `agy` CLI (default: agy).",
    )
    refresh_p.add_argument(
        "--timeout",
        type=float,
        default=25.0,
        help="Hard timeout in seconds for `agy -p /usage` (default: 25).",
    )
    refresh_p.add_argument(
        "--version-timeout",
        type=float,
        default=5.0,
        help="Hard timeout in seconds for `agy --version` (default: 5).",
    )
    refresh_p.add_argument(
        "--home",
        type=Path,
        default=None,
        help="Optional HOME directory for `agy` (never reads or copies token files).",
    )
    refresh_p.add_argument(
        "--gemini-home",
        type=Path,
        default=None,
        help="Optional GEMINI_HOME directory passed to `agy`.",
    )
    refresh_p.add_argument(
        "--json",
        action="store_true",
        dest="output_json",
        help="Print the refreshed normalized cache snapshot JSON to stdout.",
    )

    serve_p = subparsers.add_parser(
        "serve",
        help="Serve the cached quota snapshot over read-only HTTP (never invokes `agy`).",
    )
    serve_p.add_argument(
        "--cache",
        type=Path,
        default=_default_cache_path(),
        help="Path to the normalized non-secret quota cache JSON file.",
    )
    serve_p.add_argument(
        "--host",
        default=os.environ.get("ANTIGRAVITY_QUOTA_HOST", DEFAULT_HOST),
        help=f"Bind address (default: {DEFAULT_HOST}).",
    )
    serve_p.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("ANTIGRAVITY_QUOTA_PORT", str(DEFAULT_PORT))),
        help=f"Bind port (default: {DEFAULT_PORT}).",
    )
    serve_p.add_argument(
        "--account-id",
        default=os.environ.get("ANTIGRAVITY_QUOTA_ACCOUNT_ID", DEFAULT_ACCOUNT_ID),
        help=f"T3 HTTP quota account id (default: {DEFAULT_ACCOUNT_ID}).",
    )
    serve_p.add_argument(
        "--account-label",
        default=os.environ.get("ANTIGRAVITY_QUOTA_ACCOUNT_LABEL", DEFAULT_ACCOUNT_LABEL),
        help=f"Base T3 account label before freshness suffix (default: {DEFAULT_ACCOUNT_LABEL}).",
    )
    serve_p.add_argument(
        "--provider-instance-id",
        default=os.environ.get(
            "ANTIGRAVITY_QUOTA_PROVIDER_INSTANCE_ID", DEFAULT_PROVIDER_INSTANCE_ID
        ),
        help=(
            "T3 Antigravity providerInstanceId to bind thread details "
            f"(default: {DEFAULT_PROVIDER_INSTANCE_ID}; pass empty string to omit)."
        ),
    )
    serve_p.add_argument(
        "--stale-after-mins",
        type=int,
        default=int(
            os.environ.get("ANTIGRAVITY_QUOTA_STALE_AFTER_MINS", str(DEFAULT_STALE_AFTER_MINS))
        ),
        help=f"Mark cached snapshot stale after this many minutes (default: {DEFAULT_STALE_AFTER_MINS}).",
    )
    serve_p.add_argument(
        "--bearer-token-file",
        default=None,
        help="Optional file containing a Bearer token required on HTTP requests.",
    )
    serve_p.add_argument(
        "--allow-manual-refresh",
        action="store_true",
        help="Enable opt-in POST /refresh endpoint for manual user-triggered refreshes (GET /quota stays read-only).",
    )
    serve_p.add_argument(
        "--agy-bin",
        default=os.environ.get("ANTIGRAVITY_QUOTA_AGY_BIN", "agy"),
        help="Path or executable name for `agy` CLI when --allow-manual-refresh is enabled (default: agy).",
    )
    serve_p.add_argument(
        "--refresh-timeout",
        type=float,
        default=25.0,
        help="Hard timeout in seconds for POST /refresh `agy -p /usage` (default: 25).",
    )
    serve_p.add_argument(
        "--refresh-cooldown-secs",
        type=int,
        default=60,
        help="Minimum cooldown in seconds between POST /refresh invocations (default: 60).",
    )

    show_p = subparsers.add_parser(
        "show",
        help="Print the current cached T3 HTTP quota source v1 JSON without running `agy`.",
    )
    show_p.add_argument(
        "--cache",
        type=Path,
        default=_default_cache_path(),
        help="Path to the normalized non-secret quota cache JSON file.",
    )
    show_p.add_argument(
        "--account-id",
        default=os.environ.get("ANTIGRAVITY_QUOTA_ACCOUNT_ID", DEFAULT_ACCOUNT_ID),
    )
    show_p.add_argument(
        "--account-label",
        default=os.environ.get("ANTIGRAVITY_QUOTA_ACCOUNT_LABEL", DEFAULT_ACCOUNT_LABEL),
    )
    show_p.add_argument(
        "--provider-instance-id",
        default=os.environ.get(
            "ANTIGRAVITY_QUOTA_PROVIDER_INSTANCE_ID", DEFAULT_PROVIDER_INSTANCE_ID
        ),
    )
    show_p.add_argument(
        "--stale-after-mins",
        type=int,
        default=int(
            os.environ.get("ANTIGRAVITY_QUOTA_STALE_AFTER_MINS", str(DEFAULT_STALE_AFTER_MINS))
        ),
    )

    return parser


def _cmd_refresh(args: argparse.Namespace) -> int:
    # Lazy import keeps `serve` completely decoupled from subprocess execution.
    from .refresh import run_refresh

    try:
        state = run_refresh(
            args.cache.expanduser(),
            agy_bin=args.agy_bin,
            version_timeout_seconds=args.version_timeout,
            usage_timeout_seconds=args.timeout,
            home_dir=args.home.expanduser() if args.home else None,
            gemini_home=args.gemini_home.expanduser() if args.gemini_home else None,
        )
    except QuotaError as exc:
        print(f"error [{exc.code}]: {exc}", file=sys.stderr)
        return 1

    if args.output_json:
        print(json.dumps(state.to_dict(), indent=2))
    else:
        assert state.snapshot is not None
        print(
            f"Refreshed {len(state.snapshot.windows)} quota windows "
            f"(agy {state.snapshot.cli_version}) at {state.snapshot.refreshed_at} "
            f"-> {args.cache.expanduser()}"
        )
    return 0


def _cmd_serve(args: argparse.Namespace) -> int:
    from .http_server import ServerConfig, create_server

    try:
        provider_instance_id = validate_provider_instance_id(args.provider_instance_id)
        bearer_token = _load_bearer_token(args.bearer_token_file)
        on_manual_refresh = None
        if args.allow_manual_refresh:
            from .refresh import run_refresh

            cache_path = args.cache.expanduser()

            def _trigger_refresh() -> None:
                run_refresh(
                    cache_path,
                    agy_bin=args.agy_bin,
                    usage_timeout_seconds=args.refresh_timeout,
                )

            on_manual_refresh = _trigger_refresh

        config = ServerConfig(
            cache_path=args.cache.expanduser(),
            host=args.host,
            port=args.port,
            account_id=args.account_id,
            account_label=args.account_label,
            provider_instance_id=provider_instance_id,
            stale_after_mins=args.stale_after_mins,
            bearer_token=bearer_token,
            on_manual_refresh=on_manual_refresh,
            manual_refresh_cooldown_secs=args.refresh_cooldown_secs,
        )
    except (OSError, ValueError) as exc:
        print(f"configuration error: {exc}", file=sys.stderr)
        return 2

    server = create_server(config)
    bound_host, bound_port = server.server_address[:2]

    def _handle_signal(_signum: int, _frame: object) -> None:
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _handle_signal)
    print(
        f"Serving cached Antigravity quota (read-only) on http://{bound_host}:{bound_port}/quota "
        f"(cache: {config.cache_path})",
        file=sys.stderr,
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


def _cmd_show(args: argparse.Namespace) -> int:
    from .cache import read_cache
    from .http_server import build_t3_quota_payload

    try:
        provider_instance_id = validate_provider_instance_id(args.provider_instance_id)
        state = read_cache(args.cache.expanduser())
        if state is None or state.snapshot is None:
            raise CacheError("No cached quota snapshot available. Run `refresh` first.")
        payload, _ = build_t3_quota_payload(
            state,
            account_id=args.account_id,
            account_label=args.account_label,
            provider_instance_id=provider_instance_id,
            stale_after_mins=args.stale_after_mins,
        )
    except (CacheError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    print(json.dumps(payload, indent=2))
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.command == "refresh":
        return _cmd_refresh(args)
    if args.command == "serve":
        return _cmd_serve(args)
    if args.command == "show":
        return _cmd_show(args)
    parser.error(f"Unknown command: {args.command}")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
