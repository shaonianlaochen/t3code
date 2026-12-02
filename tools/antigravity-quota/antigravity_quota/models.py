"""Data models, validation helpers, and structured errors for Antigravity quota."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import math
import re
from typing import Any

ALLOWED_WINDOW_KINDS: frozenset[str] = frozenset({"session", "weekly", "monthly", "other"})
PROVIDER_INSTANCE_ID_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9_-]{0,63}$")
_URL_RE = re.compile(r"https?://\S+", re.IGNORECASE)
_BEARER_RE = re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]+", re.IGNORECASE)
_LONG_TOKEN_RE = re.compile(r"\b(?:ya29\.[A-Za-z0-9._-]+|AIza[0-9A-Za-z_-]{20,}|[A-Za-z0-9_-]{48,})\b")
_WHITESPACE_RE = re.compile(r"\s+")


class QuotaError(Exception):
    """Base error for quota refresh, parsing, and cache validation."""

    code: str = "quota_error"


class CliVersionError(QuotaError):
    """Raised when `agy` is missing, unreadable, or older than 1.1.11."""

    code: str = "cli_version_error"


class CliTimeoutError(QuotaError):
    """Raised when `agy` exceeds its bounded runtime."""

    code: str = "cli_timeout"


class AuthFailureError(QuotaError):
    """Raised when `agy` requires interactive sign-in or reports unauthenticated state."""

    code: str = "auth_failure"


class ModelTurnError(QuotaError):
    """Raised when `agy` output indicates `/usage` executed as a model turn."""

    code: str = "model_turn_rejected"


class MalformedQuotaError(QuotaError):
    """Raised when `agy` output is malformed, empty, or contains invalid quota values."""

    code: str = "malformed_quota"


class CacheError(QuotaError):
    """Raised when cached snapshot data is missing or invalid."""

    code: str = "cache_error"


def validate_provider_instance_id(value: str | None) -> str | None:
    """Validate optional T3 `ProviderInstanceId` slug."""
    if value is None:
        return None
    trimmed = value.strip()
    if not trimmed:
        return None
    if not PROVIDER_INSTANCE_ID_RE.match(trimmed):
        raise ValueError(
            "providerInstanceId must match ^[a-zA-Z][a-zA-Z0-9_-]{0,63}$"
        )
    return trimmed


def validate_non_empty_string(value: Any, field_name: str) -> str:
    if not isinstance(value, str):
        raise MalformedQuotaError(f"{field_name} must be a string")
    trimmed = value.strip()
    if not trimmed:
        raise MalformedQuotaError(f"{field_name} must be non-empty")
    return trimmed


def parse_iso8601_utc(raw: str) -> datetime:
    """Parse an ISO-8601 timestamp with an explicit timezone offset into UTC."""
    if not isinstance(raw, str):
        raise ValueError("timestamp must be a string")
    text = raw.strip()
    if not text:
        raise ValueError("timestamp must be non-empty")
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is None or dt.utcoffset() is None:
        raise ValueError("timestamp must include an explicit timezone")
    return dt.astimezone(timezone.utc)


def format_iso8601_utc(dt: datetime) -> str:
    """Format a timezone-aware datetime as canonical UTC ISO-8601 (`Z`)."""
    utc = dt.astimezone(timezone.utc)
    if utc.microsecond:
        # Preserve millisecond precision when present.
        ms = utc.microsecond // 1000
        return utc.strftime("%Y-%m-%dT%H:%M:%S") + f".{ms:03d}Z"
    return utc.strftime("%Y-%m-%dT%H:%M:%SZ")


def sanitize_error_message(message: str, max_length: int = 200) -> str:
    """Strip URLs, tokens, and control whitespace before persisting error text."""
    cleaned = _URL_RE.sub("[redacted-url]", message)
    cleaned = _BEARER_RE.sub("Bearer [redacted]", cleaned)
    cleaned = _LONG_TOKEN_RE.sub("[redacted-token]", cleaned)
    cleaned = _WHITESPACE_RE.sub(" ", cleaned).strip()
    if len(cleaned) > max_length:
        return cleaned[: max_length - 1].rstrip() + "…"
    return cleaned or "Quota refresh failed"


@dataclass(frozen=True, slots=True)
class QuotaWindow:
    """Normalized quota window matching T3 HTTP quota source v1 window fields."""

    id: str
    kind: str
    label: str
    used_percent: float
    resets_at: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.id, str) or not self.id.strip():
            raise MalformedQuotaError("window.id must be a non-empty string")
        if self.kind not in ALLOWED_WINDOW_KINDS:
            raise MalformedQuotaError(f"window.kind is invalid: {self.kind!r}")
        if not isinstance(self.label, str) or not self.label.strip():
            raise MalformedQuotaError("window.label must be a non-empty string")
        if isinstance(self.used_percent, bool) or not isinstance(self.used_percent, (int, float)):
            raise MalformedQuotaError("window.used_percent must be a finite number")
        if not math.isfinite(self.used_percent) or not (0.0 <= float(self.used_percent) <= 100.0):
            raise MalformedQuotaError(
                f"window.used_percent must be between 0 and 100, got {self.used_percent!r}"
            )
        if self.resets_at is not None:
            try:
                parse_iso8601_utc(self.resets_at)
            except ValueError as exc:
                raise MalformedQuotaError(f"window.resets_at is invalid: {exc}") from exc

    def to_t3_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "id": self.id,
            "kind": self.kind,
            "label": self.label,
            "usedPercent": float(self.used_percent),
        }
        if self.resets_at is not None:
            payload["resetsAt"] = self.resets_at
        return payload

    @classmethod
    def from_dict(cls, data: Any) -> QuotaWindow:
        if not isinstance(data, dict):
            raise MalformedQuotaError("window entry must be an object")
        window_id = validate_non_empty_string(data.get("id"), "window.id")
        kind = validate_non_empty_string(data.get("kind"), "window.kind")
        label = validate_non_empty_string(data.get("label"), "window.label")
        used_percent = data.get("usedPercent")
        if isinstance(used_percent, bool) or not isinstance(used_percent, (int, float)):
            raise MalformedQuotaError("window.usedPercent must be a number")
        resets_at = data.get("resetsAt")
        if resets_at is not None:
            resets_at = format_iso8601_utc(parse_iso8601_utc(resets_at))
        return cls(
            id=window_id,
            kind=kind,
            label=label,
            used_percent=0.0 if float(used_percent) == 0.0 else float(used_percent),
            resets_at=resets_at,
        )


@dataclass(frozen=True, slots=True)
class QuotaSnapshot:
    """Normalized non-secret quota snapshot captured from a manual refresh."""

    refreshed_at: str
    windows: tuple[QuotaWindow, ...]
    cli_version: str | None = None

    def __post_init__(self) -> None:
        try:
            parse_iso8601_utc(self.refreshed_at)
        except ValueError as exc:
            raise MalformedQuotaError(f"snapshot.refreshed_at is invalid: {exc}") from exc
        if not self.windows:
            raise MalformedQuotaError("snapshot must contain at least one quota window")
        seen_ids: set[str] = set()
        for window in self.windows:
            if window.id in seen_ids:
                raise MalformedQuotaError(f"duplicate window id in snapshot: {window.id!r}")
            seen_ids.add(window.id)

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "refreshedAt": self.refreshed_at,
            "windows": [w.to_t3_dict() for w in self.windows],
        }
        if self.cli_version is not None:
            payload["cliVersion"] = self.cli_version
        return payload

    @classmethod
    def from_dict(cls, data: Any) -> QuotaSnapshot:
        if not isinstance(data, dict):
            raise MalformedQuotaError("snapshot must be an object")
        refreshed_raw = validate_non_empty_string(data.get("refreshedAt"), "snapshot.refreshedAt")
        refreshed_at = format_iso8601_utc(parse_iso8601_utc(refreshed_raw))
        raw_windows = data.get("windows")
        if not isinstance(raw_windows, list) or not raw_windows:
            raise MalformedQuotaError("snapshot.windows must be a non-empty list")
        windows = tuple(QuotaWindow.from_dict(item) for item in raw_windows)
        cli_version = data.get("cliVersion")
        if cli_version is not None:
            if not isinstance(cli_version, str) or not cli_version.strip():
                raise MalformedQuotaError("snapshot.cliVersion must be a non-empty string")
            cli_version = cli_version.strip()
        return cls(refreshed_at=refreshed_at, windows=windows, cli_version=cli_version)


@dataclass(frozen=True, slots=True)
class CacheState:
    """Persisted non-secret cache document holding last good snapshot and refresh status."""

    snapshot: QuotaSnapshot | None
    last_attempt_at: str | None = None
    last_error: str | None = None
    last_error_code: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "cacheVersion": 1,
            "snapshot": self.snapshot.to_dict() if self.snapshot is not None else None,
            "lastAttemptAt": self.last_attempt_at,
            "lastError": self.last_error,
            "lastErrorCode": self.last_error_code,
        }

    @classmethod
    def from_dict(cls, data: Any) -> CacheState:
        if not isinstance(data, dict):
            raise CacheError("cache file root must be a JSON object")
        if data.get("cacheVersion") != 1:
            raise CacheError(f"unsupported cacheVersion: {data.get('cacheVersion')!r}")
        raw_snapshot = data.get("snapshot")
        snapshot = None if raw_snapshot is None else QuotaSnapshot.from_dict(raw_snapshot)
        last_attempt_at = data.get("lastAttemptAt")
        if last_attempt_at is not None:
            last_attempt_at = format_iso8601_utc(parse_iso8601_utc(last_attempt_at))
        last_error = data.get("lastError")
        if last_error is not None and not isinstance(last_error, str):
            raise CacheError("cache.lastError must be a string or null")
        last_error_code = data.get("lastErrorCode")
        if last_error_code is not None and not isinstance(last_error_code, str):
            raise CacheError("cache.lastErrorCode must be a string or null")
        return cls(
            snapshot=snapshot,
            last_attempt_at=last_attempt_at,
            last_error=last_error,
            last_error_code=last_error_code,
        )
