"""Read-only localhost HTTP server exposing cached quota in T3 HTTP quota source v1 format.

By design, this module NEVER imports `subprocess` or `refresh` and NEVER invokes `agy`.
Every GET/HEAD request reads only the local normalized cache file.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import hmac
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import threading
from typing import Any, Callable
from urllib.parse import urlsplit

from . import (
    DEFAULT_ACCOUNT_ID,
    DEFAULT_ACCOUNT_LABEL,
    DEFAULT_HOST,
    DEFAULT_PORT,
    DEFAULT_PROVIDER_INSTANCE_ID,
    DEFAULT_STALE_AFTER_MINS,
    HTTP_QUOTA_SCHEMA_VERSION,
)
from .cache import read_cache
from .models import (
    CacheError,
    CacheState,
    parse_iso8601_utc,
    validate_provider_instance_id,
)

QUOTA_PATHS: frozenset[str] = frozenset({"/", "/quota", "/v1/quota"})
HEALTH_PATH: str = "/healthz"
REFRESH_PATH: str = "/refresh"


@dataclass(frozen=True, slots=True)
class ServerConfig:
    cache_path: Path
    host: str = DEFAULT_HOST
    port: int = DEFAULT_PORT
    account_id: str = DEFAULT_ACCOUNT_ID
    account_label: str = DEFAULT_ACCOUNT_LABEL
    provider_instance_id: str | None = DEFAULT_PROVIDER_INSTANCE_ID
    stale_after_mins: int = DEFAULT_STALE_AFTER_MINS
    bearer_token: str | None = None
    on_manual_refresh: Callable[[], Any] | None = None
    manual_refresh_cooldown_secs: int = 60

    def __post_init__(self) -> None:
        if not isinstance(self.account_id, str) or not self.account_id.strip():
            raise ValueError("account_id must be a non-empty string")
        if not isinstance(self.account_label, str) or not self.account_label.strip():
            raise ValueError("account_label must be a non-empty string")
        validate_provider_instance_id(self.provider_instance_id)
        if self.stale_after_mins < 1:
            raise ValueError("stale_after_mins must be >= 1")
        if self.manual_refresh_cooldown_secs < 0:
            raise ValueError("manual_refresh_cooldown_secs must be >= 0")


def format_age(age_seconds: int) -> str:
    """Format a non-negative age in seconds into a compact human-readable label."""
    if age_seconds < 60:
        return "just now"
    minutes = age_seconds // 60
    if minutes < 60:
        return f"{minutes}m ago"
    hours = minutes // 60
    rem_minutes = minutes % 60
    if hours < 48:
        return f"{hours}h {rem_minutes}m ago" if rem_minutes else f"{hours}h ago"
    days = hours // 24
    return f"{days}d ago"


def compute_freshness(
    state: CacheState,
    *,
    base_label: str,
    stale_after_mins: int,
    now: datetime | None = None,
) -> tuple[str, str, int]:
    """Compute `(formatted_account_label, freshness_status, age_seconds)` for a valid snapshot."""
    if state.snapshot is None:
        raise CacheError("No cached snapshot available.")

    current_utc = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    refreshed_dt = parse_iso8601_utc(state.snapshot.refreshed_at)
    age_seconds = max(0, int((current_utc - refreshed_dt).total_seconds()))
    is_stale = age_seconds > stale_after_mins * 60
    age_text = format_age(age_seconds)
    ts_text = refreshed_dt.strftime("%Y-%m-%d %H:%M UTC")
    clean_base = base_label.strip()

    if state.last_error:
        if is_stale:
            return (
                f"{clean_base} · stale ({age_text}, last refresh failed)",
                "stale",
                age_seconds,
            )
        return (
            f"{clean_base} · cached {age_text} (last refresh failed)",
            "cached-refresh-failed",
            age_seconds,
        )

    if is_stale:
        return (
            f"{clean_base} · stale ({age_text}, refreshed {ts_text})",
            "stale",
            age_seconds,
        )

    return (
        f"{clean_base} · refreshed {ts_text} ({age_text})",
        "fresh",
        age_seconds,
    )


def build_t3_quota_payload(
    state: CacheState,
    *,
    account_id: str = DEFAULT_ACCOUNT_ID,
    account_label: str = DEFAULT_ACCOUNT_LABEL,
    provider_instance_id: str | None = DEFAULT_PROVIDER_INSTANCE_ID,
    stale_after_mins: int = DEFAULT_STALE_AFTER_MINS,
    now: datetime | None = None,
) -> tuple[dict[str, Any], dict[str, str]]:
    """Render a cached snapshot into T3 HTTP quota source version 1 JSON + response headers."""
    if state.snapshot is None:
        raise CacheError("No valid Antigravity quota snapshot cached yet.")

    validated_instance_id = validate_provider_instance_id(provider_instance_id)
    labeled, freshness, age_seconds = compute_freshness(
        state,
        base_label=account_label,
        stale_after_mins=stale_after_mins,
        now=now,
    )

    account: dict[str, Any] = {
        "id": account_id.strip(),
        "label": labeled,
        "windows": [window.to_t3_dict() for window in state.snapshot.windows],
    }
    if validated_instance_id is not None:
        account["providerInstanceId"] = validated_instance_id

    payload: dict[str, Any] = {
        "version": HTTP_QUOTA_SCHEMA_VERSION,
        "accounts": [account],
    }

    headers = {
        "X-Quota-Refreshed-At": state.snapshot.refreshed_at,
        "X-Quota-Age-Seconds": str(age_seconds),
        "X-Quota-Freshness": freshness,
    }
    if state.last_error:
        headers["X-Quota-Last-Refresh-Failed"] = "true"
    if state.last_attempt_at:
        headers["X-Quota-Last-Attempt-At"] = state.last_attempt_at

    return payload, headers


class QuotaHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        server_address: tuple[str, int],
        handler_cls: type[BaseHTTPRequestHandler],
        *,
        config: ServerConfig,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self.config = config
        self.clock = clock or (lambda: datetime.now(timezone.utc))
        self.refresh_lock = threading.Lock()
        self.last_manual_refresh_at: datetime | None = None
        super().__init__(server_address, handler_cls)


class QuotaRequestHandler(BaseHTTPRequestHandler):
    server: QuotaHTTPServer

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Keep stdout clean and avoid logging request headers/tokens.
        return

    def _is_authorized(self) -> bool:
        expected = self.server.config.bearer_token
        if not expected:
            return True
        auth_header = self.headers.get("Authorization", "")
        prefix = "Bearer "
        if not auth_header.startswith(prefix):
            return False
        provided = auth_header[len(prefix) :]
        return hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))

    def _send_json(
        self,
        status: HTTPStatus,
        body: dict[str, Any],
        *,
        extra_headers: dict[str, str] | None = None,
        head_only: bool = False,
    ) -> None:
        encoded = (json.dumps(body, separators=(",", ":")) + "\n").encode("utf-8")
        self.send_response(status.value)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if extra_headers:
            for key, value in extra_headers.items():
                self.send_header(key, value)
        self.end_headers()
        if not head_only:
            self.wfile.write(encoded)

    def _handle_read(self, *, head_only: bool) -> None:
        if not self._is_authorized():
            self._send_json(
                HTTPStatus.UNAUTHORIZED,
                {"error": "unauthorized", "message": "Missing or invalid bearer token."},
                extra_headers={"WWW-Authenticate": "Bearer"},
                head_only=head_only,
            )
            return

        path = urlsplit(self.path).path
        cfg = self.server.config
        now = self.server.clock()

        if path == HEALTH_PATH:
            self._handle_health(cfg, now, head_only=head_only)
            return

        if path not in QUOTA_PATHS:
            self._send_json(
                HTTPStatus.NOT_FOUND,
                {"error": "not_found", "message": "Unknown route."},
                head_only=head_only,
            )
            return

        try:
            state = read_cache(cfg.cache_path)
        except CacheError as exc:
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {"error": "invalid_cache", "message": str(exc)},
                head_only=head_only,
            )
            return

        if state is None or state.snapshot is None:
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {
                    "error": "no_snapshot",
                    "message": "No valid Antigravity quota snapshot is cached yet. Run manual refresh.",
                },
                head_only=head_only,
            )
            return

        payload, extra_headers = build_t3_quota_payload(
            state,
            account_id=cfg.account_id,
            account_label=cfg.account_label,
            provider_instance_id=cfg.provider_instance_id,
            stale_after_mins=cfg.stale_after_mins,
            now=now,
        )
        self._send_json(
            HTTPStatus.OK,
            payload,
            extra_headers=extra_headers,
            head_only=head_only,
        )

    def _handle_health(self, cfg: ServerConfig, now: datetime, *, head_only: bool) -> None:
        try:
            state = read_cache(cfg.cache_path)
        except CacheError as exc:
            self._send_json(
                HTTPStatus.OK,
                {
                    "status": "invalid_cache",
                    "hasSnapshot": False,
                    "error": str(exc),
                },
                head_only=head_only,
            )
            return

        if state is None or state.snapshot is None:
            self._send_json(
                HTTPStatus.OK,
                {
                    "status": "empty",
                    "hasSnapshot": False,
                    "lastAttemptAt": state.last_attempt_at if state else None,
                    "lastError": state.last_error if state else None,
                    "lastErrorCode": state.last_error_code if state else None,
                },
                head_only=head_only,
            )
            return

        _, freshness, age_seconds = compute_freshness(
            state,
            base_label=cfg.account_label,
            stale_after_mins=cfg.stale_after_mins,
            now=now,
        )
        self._send_json(
            HTTPStatus.OK,
            {
                "status": "ok",
                "hasSnapshot": True,
                "refreshedAt": state.snapshot.refreshed_at,
                "cliVersion": state.snapshot.cli_version,
                "windowCount": len(state.snapshot.windows),
                "ageSeconds": age_seconds,
                "freshness": freshness,
                "lastAttemptAt": state.last_attempt_at,
                "lastError": state.last_error,
                "lastErrorCode": state.last_error_code,
            },
            head_only=head_only,
        )

    def _method_not_allowed(self) -> None:
        self._send_json(
            HTTPStatus.METHOD_NOT_ALLOWED,
            {"error": "method_not_allowed", "message": "This endpoint is read-only (GET/HEAD)."},
            extra_headers={"Allow": "GET, HEAD"},
        )

    def do_GET(self) -> None:  # noqa: N802
        self._handle_read(head_only=False)

    def do_HEAD(self) -> None:  # noqa: N802
        self._handle_read(head_only=True)

    def do_POST(self) -> None:  # noqa: N802
        server = self.server
        assert isinstance(server, QuotaHTTPServer)
        cfg = server.config
        path = urlsplit(self.path).path
        if cfg.on_manual_refresh is None or path != REFRESH_PATH:
            self._method_not_allowed()
            return
        if not self._is_authorized():
            self._send_json(
                HTTPStatus.UNAUTHORIZED,
                {"error": "unauthorized", "message": "Missing or invalid bearer token."},
                extra_headers={"WWW-Authenticate": "Bearer"},
            )
            return

        now = server.clock().astimezone(timezone.utc)
        skipped_reason: str | None = None
        refresh_error: str | None = None
        with server.refresh_lock:
            last_at = server.last_manual_refresh_at
            if (
                last_at is not None
                and cfg.manual_refresh_cooldown_secs > 0
                and (now - last_at).total_seconds() < cfg.manual_refresh_cooldown_secs
            ):
                skipped_reason = "cooldown"
            else:
                try:
                    cfg.on_manual_refresh()
                    server.last_manual_refresh_at = server.clock().astimezone(timezone.utc)
                except Exception as exc:  # noqa: BLE001
                    refresh_error = str(exc) or "Manual quota refresh failed."

        if refresh_error is not None:
            self._send_json(
                HTTPStatus.BAD_GATEWAY,
                {"error": "refresh_failed", "message": refresh_error},
            )
            return

        try:
            state = read_cache(cfg.cache_path)
        except CacheError as exc:
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {"error": "invalid_cache", "message": str(exc)},
            )
            return

        if state is None or state.snapshot is None:
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {"error": "no_snapshot", "message": "No valid Antigravity quota snapshot cached."},
            )
            return

        after = server.clock().astimezone(timezone.utc)
        payload, extra_headers = build_t3_quota_payload(
            state,
            account_id=cfg.account_id,
            account_label=cfg.account_label,
            provider_instance_id=cfg.provider_instance_id,
            stale_after_mins=cfg.stale_after_mins,
            now=after,
        )
        if skipped_reason is not None:
            extra_headers["X-Quota-Refresh-Skipped"] = skipped_reason
        self._send_json(HTTPStatus.OK, payload, extra_headers=extra_headers)

    def do_PUT(self) -> None:  # noqa: N802
        self._method_not_allowed()

    def do_PATCH(self) -> None:  # noqa: N802
        self._method_not_allowed()

    def do_DELETE(self) -> None:  # noqa: N802
        self._method_not_allowed()


def create_server(
    config: ServerConfig,
    *,
    clock: Callable[[], datetime] | None = None,
) -> QuotaHTTPServer:
    """Instantiate the read-only HTTP server without starting its blocking loop."""
    return QuotaHTTPServer(
        (config.host, config.port),
        QuotaRequestHandler,
        config=config,
        clock=clock,
    )
