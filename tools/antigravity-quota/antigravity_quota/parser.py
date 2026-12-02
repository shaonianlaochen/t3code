"""Strict, schema-robust parser for official `agy -p /usage --output-format json` output."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import math
import re
from typing import Any

from . import MIN_CLI_VERSION
from .models import (
    AuthFailureError,
    CliVersionError,
    MalformedQuotaError,
    ModelTurnError,
    QuotaWindow,
    format_iso8601_utc,
    parse_iso8601_utc,
    sanitize_error_message,
)

# Epoch-zero (`1970-01-01T00:00:00Z`) and pre-2000 values are sentinel timestamps on full pools.
MIN_VALID_RESET_UTC = datetime(2000, 1, 1, tzinfo=timezone.utc)
ROLLING_SENTINEL_TOLERANCE_SECONDS = 60.0

INTERACTIVE_SIGN_IN_MARKER = "authentication required. please visit the url"

SIGNED_OUT_PHRASES: tuple[str, ...] = (
    "not logged into antigravity",
    "not logged in",
    "not signed in",
    "not authenticated",
    "not-authenticated",
    "unauthenticated",
    "run agy login",
    "please sign in",
    "please log in",
    "sign in to antigravity",
    "no credentials",
    "authentication required",
)

_SEMVER_RE = re.compile(r"\bv?(\d+)\.(\d+)\.(\d+)\b", re.IGNORECASE)
_SLUG_RE = re.compile(r"[^a-z0-9]+")
_WINDOW_SUFFIX_RE = re.compile(r"-(?:5h|weekly|monthly|session|quota)$")

_WINDOW_DURATION_MINS: dict[str, int] = {
    "5h": 5 * 60,
    "weekly": 7 * 24 * 60,
}

_WINDOW_KIND_ORDER: dict[str, int] = {
    "session": 0,
    "weekly": 1,
    "monthly": 2,
    "other": 3,
}

_ENVELOPE_WRAPPER_KEYS: tuple[str, ...] = (
    "command",
    "output",
    "content",
    "data",
    "result",
    "payload",
)

_MAX_UNWRAP_DEPTH = 6


def _reject_json_constant(constant: str) -> Any:
    raise ValueError(f"Non-standard JSON numeric constant not allowed: {constant}")


def _strict_json_loads(text: str) -> Any:
    return json.loads(text, parse_constant=_reject_json_constant)


def parse_cli_version(raw: str) -> tuple[int, int, int] | None:
    """Extract the first semantic version tuple `(major, minor, patch)` from CLI output."""
    match = _SEMVER_RE.search(raw or "")
    if not match:
        return None
    return (int(match.group(1)), int(match.group(2)), int(match.group(3)))


def ensure_supported_cli_version(raw: str) -> str:
    """Validate that `agy --version` output meets `MIN_CLI_VERSION` (`>= 1.1.11`)."""
    parsed = parse_cli_version(raw)
    if parsed is None:
        raise CliVersionError("Could not parse Antigravity CLI version from `agy --version`.")
    version_str = f"{parsed[0]}.{parsed[1]}.{parsed[2]}"
    if parsed < MIN_CLI_VERSION:
        min_str = ".".join(str(part) for part in MIN_CLI_VERSION)
        raise CliVersionError(
            f"Antigravity CLI {version_str} is older than required minimum {min_str}."
        )
    return version_str


def contains_interactive_sign_in_prompt(text: str) -> bool:
    """Return True when CLI output asks the user to open a browser URL to sign in."""
    return INTERACTIVE_SIGN_IN_MARKER in (text or "").lower()


def output_looks_signed_out(text: str) -> bool:
    """Detect unauthenticated or signed-out CLI output, including structured AGY_ERROR lines."""
    if not text:
        return False
    lowered = text.lower()
    if any(phrase in lowered for phrase in SIGNED_OUT_PHRASES):
        return True
    for line in text.splitlines():
        marker_idx = line.find("AGY_ERROR:")
        if marker_idx == -1:
            continue
        tail = line[marker_idx + len("AGY_ERROR:") :].strip()
        try:
            payload = _strict_json_loads(tail)
        except ValueError:
            continue
        if isinstance(payload, dict):
            status = payload.get("status")
            error_code = payload.get("error_code")
            if isinstance(status, str) and status.strip().upper() == "UNAUTHENTICATED":
                return True
            if error_code == 401 and not isinstance(error_code, bool):
                return True
    return False


def extract_json_objects(stdout: str) -> list[dict[str, Any]]:
    """Extract top-level JSON objects from stdout, tolerating startup notices and pretty-printing."""
    if not stdout or not stdout.strip():
        return []
    stripped = stdout.strip()
    try:
        whole = _strict_json_loads(stripped)
    except ValueError:
        whole = None
    if isinstance(whole, dict):
        return [whole]

    decoder = json.JSONDecoder(parse_constant=_reject_json_constant)
    objects: list[dict[str, Any]] = []
    pos = 0
    length = len(stdout)
    while pos < length:
        brace = stdout.find("{", pos)
        if brace == -1:
            break
        try:
            obj, end = decoder.raw_decode(stdout, brace)
        except ValueError:
            pos = brace + 1
            continue
        if isinstance(obj, dict):
            objects.append(obj)
        pos = max(end, brace + 1)
    return objects


def _is_positive_number(value: Any) -> bool:
    return (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(value)
        and float(value) > 0.0
    )


def _dict_shows_model_turn(obj: dict[str, Any], depth: int = 0) -> bool:
    if depth > _MAX_UNWRAP_DEPTH:
        return False
    if _is_positive_number(obj.get("num_turns")):
        return True
    conv_id = obj.get("conversation_id")
    if isinstance(conv_id, str) and conv_id.strip():
        return True
    usage = obj.get("usage")
    if isinstance(usage, dict):
        for token_key in ("input_tokens", "output_tokens", "total_tokens", "thinking_tokens"):
            if _is_positive_number(usage.get(token_key)):
                return True
    for key in ("output", "content", "result", "payload"):
        nested = obj.get(key)
        if isinstance(nested, dict) and _dict_shows_model_turn(nested, depth + 1):
            return True
        if isinstance(nested, str):
            parsed = _try_parse_json_string(nested)
            if isinstance(parsed, dict) and _dict_shows_model_turn(parsed, depth + 1):
                return True
        if isinstance(nested, list):
            for item in nested:
                if isinstance(item, dict):
                    if _dict_shows_model_turn(item, depth + 1):
                        return True
                    for block_key in ("json", "data", "text", "value"):
                        sub = item.get(block_key)
                        if isinstance(sub, dict) and _dict_shows_model_turn(sub, depth + 1):
                            return True
                        if isinstance(sub, str):
                            parsed = _try_parse_json_string(sub)
                            if isinstance(parsed, dict) and _dict_shows_model_turn(parsed, depth + 1):
                                return True
    return False


def output_shows_model_turn(stdout: str) -> bool:
    """Return True if any JSON object in stdout indicates `/usage` ran as a model turn."""
    return any(_dict_shows_model_turn(obj) for obj in extract_json_objects(stdout))


def _normalize_command_name(name: Any) -> str | None:
    if not isinstance(name, str):
        return None
    normalized = name.strip().lstrip("/").lower()
    return normalized or None


def _check_envelope_status_and_errors(obj: dict[str, Any]) -> None:
    status = obj.get("status")
    if isinstance(status, str):
        upper = status.strip().upper()
        if upper in {"ERROR", "FAILED", "FAILURE", "UNAUTHENTICATED"}:
            reason_parts: list[str] = []
            for key in ("error", "message", "detail"):
                val = obj.get(key)
                if isinstance(val, str) and val.strip():
                    reason_parts.append(val.strip())
                elif isinstance(val, dict):
                    msg = val.get("message") or val.get("detail")
                    if isinstance(msg, str) and msg.strip():
                        reason_parts.append(msg.strip())
            cmd = obj.get("command")
            if isinstance(cmd, dict):
                cmd_err = cmd.get("error") or cmd.get("message")
                if isinstance(cmd_err, str) and cmd_err.strip():
                    reason_parts.append(cmd_err.strip())
            reason = sanitize_error_message("; ".join(reason_parts)) if reason_parts else ""
            error_code = obj.get("error_code")
            if (
                upper == "UNAUTHENTICATED"
                or (error_code == 401 and not isinstance(error_code, bool))
                or output_looks_signed_out(reason)
            ):
                raise AuthFailureError(
                    f"Antigravity CLI authentication error: {reason}"
                    if reason
                    else "Antigravity CLI reported an authentication error."
                )
            raise MalformedQuotaError(
                f"Antigravity CLI returned {upper}: {reason}"
                if reason
                else f"Antigravity CLI returned status {upper}."
            )
        if upper not in {"SUCCESS", "OK"}:
            raise MalformedQuotaError(f"Unexpected Antigravity CLI status: {status!r}")

    command = obj.get("command")
    if isinstance(command, dict) and "name" in command:
        cmd_name = _normalize_command_name(command.get("name"))
        if cmd_name != "usage":
            raise MalformedQuotaError(
                f"Expected command.name 'usage', got {command.get('name')!r}"
            )


def _try_parse_json_string(value: str) -> Any | None:
    stripped = value.strip()
    if not stripped or not stripped.startswith(("{", "[")):
        return None
    try:
        return _strict_json_loads(stripped)
    except ValueError:
        return None


def _unwrap_quota_container(node: Any, depth: int = 0) -> dict[str, Any] | None:
    """Locate the structured `groups` or `buckets` container across official nested wrappers."""
    if depth > _MAX_UNWRAP_DEPTH:
        return None

    if isinstance(node, str):
        parsed = _try_parse_json_string(node)
        if parsed is not None:
            return _unwrap_quota_container(parsed, depth + 1)
        return None

    if isinstance(node, list):
        for item in node:
            if isinstance(item, dict):
                # Handle content-block arrays like [{"type": "json", "json": {...}}]
                # or [{"type": "text", "text": "{...}"}]
                for block_key in ("json", "data", "output", "content", "text", "value"):
                    if block_key in item:
                        found = _unwrap_quota_container(item[block_key], depth + 1)
                        if found is not None:
                            return found
                found = _unwrap_quota_container(item, depth + 1)
                if found is not None:
                    return found
            elif isinstance(item, str):
                found = _unwrap_quota_container(item, depth + 1)
                if found is not None:
                    return found
        return None

    if not isinstance(node, dict):
        return None

    if "command" in node and isinstance(node["command"], dict) and "name" in node["command"]:
        if _normalize_command_name(node["command"].get("name")) != "usage":
            raise MalformedQuotaError(
                f"Expected command.name 'usage', got {node['command'].get('name')!r}"
            )

    if isinstance(node.get("groups"), list):
        return node
    if isinstance(node.get("buckets"), list):
        return node

    for key in _ENVELOPE_WRAPPER_KEYS:
        if key in node and node[key] is not None:
            found = _unwrap_quota_container(node[key], depth + 1)
            if found is not None:
                return found

    return None


def _slugify(text: str) -> str:
    return _SLUG_RE.sub("-", text.strip().lower()).strip("-")


def _classify_window(bucket: dict[str, Any], bucket_id: str) -> tuple[str, str, int | None]:
    raw_window = bucket.get("window")
    window_norm = raw_window.strip().lower() if isinstance(raw_window, str) else ""

    if window_norm in {"5h", "5-hour", "5hr", "session", "hourly"} or (
        not window_norm and bucket_id.endswith("-5h")
    ):
        return ("session", "5-hour", _WINDOW_DURATION_MINS["5h"])
    if window_norm in {"weekly", "7d", "week"} or (
        not window_norm and bucket_id.endswith("-weekly")
    ):
        return ("weekly", "Weekly", _WINDOW_DURATION_MINS["weekly"])
    if window_norm in {"monthly", "30d", "month"} or (
        not window_norm and bucket_id.endswith("-monthly")
    ):
        return ("monthly", "Monthly", None)

    raw_name = bucket.get("name")
    period_label = raw_name.strip() if isinstance(raw_name, str) and raw_name.strip() else "Quota"
    return ("other", period_label, None)


def _derive_family_label(bucket_id: str, group_name: str | None) -> str:
    if bucket_id.startswith("gemini-argon-"):
        return group_name or "Gemini Argon"
    if bucket_id.startswith("gemini-carbon-"):
        return group_name or "Gemini Carbon"
    if bucket_id.startswith("gemini-"):
        return "Gemini"
    if bucket_id.startswith("3p-"):
        return "Claude & GPT (shared)"
    return group_name or bucket_id


def _extract_used_percent(bucket: dict[str, Any], bucket_id: str) -> float:
    """Strictly parse percentage/fraction fields into usedPercent in [0, 100]. Never guess."""
    candidates: list[float] = []

    def _parse_fraction(key: str, invert: bool) -> None:
        if key not in bucket or bucket[key] is None:
            return
        val = bucket[key]
        if isinstance(val, bool) or not isinstance(val, (int, float)):
            raise MalformedQuotaError(f"Bucket {bucket_id!r} has non-numeric {key}")
        fval = float(val)
        if not math.isfinite(fval) or not (0.0 <= fval <= 1.0):
            raise MalformedQuotaError(
                f"Bucket {bucket_id!r} has out-of-range {key}: {val!r} (expected 0..1)"
            )
        candidates.append((1.0 - fval) * 100.0 if invert else fval * 100.0)

    def _parse_percent(key: str, invert: bool) -> None:
        if key not in bucket or bucket[key] is None:
            return
        val = bucket[key]
        if isinstance(val, bool) or not isinstance(val, (int, float)):
            raise MalformedQuotaError(f"Bucket {bucket_id!r} has non-numeric {key}")
        fval = float(val)
        if not math.isfinite(fval) or not (0.0 <= fval <= 100.0):
            raise MalformedQuotaError(
                f"Bucket {bucket_id!r} has out-of-range {key}: {val!r} (expected 0..100)"
            )
        candidates.append(100.0 - fval if invert else fval)

    for key in ("remaining_fraction", "remainingFraction"):
        _parse_fraction(key, invert=True)
    for key in ("used_fraction", "usedFraction"):
        _parse_fraction(key, invert=False)
    for key in ("used_percent", "usedPercent", "used_percentage"):
        _parse_percent(key, invert=False)
    for key in ("remaining_percent", "remainingPercent", "remaining_percentage"):
        _parse_percent(key, invert=True)

    if not candidates:
        raise MalformedQuotaError(f"Bucket {bucket_id!r} is missing a valid quota percentage")

    if max(candidates) - min(candidates) > 1.0:
        raise MalformedQuotaError(f"Bucket {bucket_id!r} contains conflicting quota percentages")

    used = round(candidates[0], 4)
    return 0.0 if used == 0.0 else used


def _extract_reset_time(
    bucket: dict[str, Any],
    *,
    used_percent: float,
    window_duration_mins: int | None,
    requested_at: datetime | None,
) -> str | None:
    """Retain valid reset timestamps; omit sentinel epoch-zero, rolling full-window, or invalid values."""
    raw_reset: Any = None
    for key in ("reset_time", "resetTime", "resets_at", "resetsAt"):
        if key in bucket and bucket[key] is not None:
            raw_reset = bucket[key]
            break

    if not isinstance(raw_reset, str) or not raw_reset.strip():
        return None

    try:
        reset_dt = parse_iso8601_utc(raw_reset)
    except ValueError:
        return None

    if reset_dt < MIN_VALID_RESET_UTC:
        return None

    description = bucket.get("description")
    has_description = isinstance(description, str) and bool(description.strip())
    if (
        used_percent == 0.0
        and not has_description
        and window_duration_mins is not None
        and requested_at is not None
    ):
        delta_seconds = (reset_dt - requested_at.astimezone(timezone.utc)).total_seconds()
        expected_seconds = window_duration_mins * 60.0
        if abs(delta_seconds - expected_seconds) <= ROLLING_SENTINEL_TOLERANCE_SECONDS:
            return None

    return format_iso8601_utc(reset_dt)


def _derive_bucket_id(bucket: dict[str, Any], group_name: str | None) -> str:
    raw_id = bucket.get("id")
    if isinstance(raw_id, str) and raw_id.strip():
        return raw_id.strip()

    raw_window = bucket.get("window")
    raw_name = bucket.get("name")
    group_slug = _slugify(group_name or "")
    window_slug = _slugify(raw_window if isinstance(raw_window, str) else "")
    name_slug = _slugify(raw_name if isinstance(raw_name, str) else "")

    if group_slug == "gemini-models":
        group_slug = "gemini"
    elif group_slug in {"claude-and-gpt-models", "claude-gpt-models"}:
        group_slug = "3p"

    parts = [part for part in (group_slug, window_slug or name_slug) if part]
    if not parts:
        raise MalformedQuotaError("Quota bucket is missing a stable id/group/window identifier")
    return "-".join(parts)


def _window_sort_key(window: QuotaWindow) -> tuple[int, str, int, str]:
    family_key = _WINDOW_SUFFIX_RE.sub("", window.id)
    return (
        0 if window.id.startswith("gemini-") else 1,
        family_key,
        _WINDOW_KIND_ORDER.get(window.kind, 99),
        window.id,
    )


def parse_usage_stdout(
    stdout: str,
    *,
    requested_at: datetime | None = None,
) -> tuple[QuotaWindow, ...]:
    """Parse `agy -p /usage --output-format json` stdout into ordered `QuotaWindow` entries."""
    objects = extract_json_objects(stdout)
    if not objects:
        if output_looks_signed_out(stdout):
            raise AuthFailureError("Antigravity CLI requires sign-in.")
        raise MalformedQuotaError("Antigravity CLI did not emit a JSON quota envelope.")

    for obj in objects:
        if _dict_shows_model_turn(obj):
            raise ModelTurnError(
                "Rejected Antigravity CLI output: `/usage` executed as a model turn."
            )

    last_error: Exception | None = None
    for obj in objects:
        try:
            _check_envelope_status_and_errors(obj)
        except AuthFailureError:
            raise
        except MalformedQuotaError as exc:
            last_error = exc
            continue

        try:
            container = _unwrap_quota_container(obj)
        except MalformedQuotaError as exc:
            last_error = exc
            continue

        if container is None:
            response_text = obj.get("response")
            if isinstance(response_text, str) and response_text.strip() and "command" not in obj:
                raise ModelTurnError(
                    "Rejected Antigravity CLI output: unexpected model text response without `/usage` payload."
                )
            continue

        windows = _parse_container_windows(container, requested_at=requested_at)
        if not windows:
            raise MalformedQuotaError("Antigravity CLI returned no usable quota windows.")
        return windows

    if last_error is not None:
        raise last_error
    if output_looks_signed_out(stdout):
        raise AuthFailureError("Antigravity CLI requires sign-in.")
    raise MalformedQuotaError("Antigravity CLI output did not contain a valid `/usage` quota payload.")


def _parse_container_windows(
    container: dict[str, Any],
    *,
    requested_at: datetime | None,
) -> tuple[QuotaWindow, ...]:
    groups_raw = container.get("groups")
    if groups_raw is not None:
        if not isinstance(groups_raw, list):
            raise MalformedQuotaError("Usage payload `groups` must be a list.")
        group_entries: list[tuple[str | None, list[Any]]] = []
        for group in groups_raw:
            if not isinstance(group, dict):
                raise MalformedQuotaError("Each entry in `groups` must be an object.")
            raw_group_name = group.get("name")
            group_name = (
                raw_group_name.strip()
                if isinstance(raw_group_name, str) and raw_group_name.strip()
                else None
            )
            buckets = group.get("buckets")
            if buckets is None and "windows" in group:
                buckets = group.get("windows")
            if not isinstance(buckets, list):
                raise MalformedQuotaError("Each group in `/usage` payload must include a `buckets` list.")
            group_entries.append((group_name, buckets))
    else:
        buckets_raw = container.get("buckets")
        if not isinstance(buckets_raw, list):
            raise MalformedQuotaError("Usage payload must contain `groups` or `buckets`.")
        group_entries = [(None, buckets_raw)]

    windows: list[QuotaWindow] = []
    seen_ids: set[str] = set()
    for group_name, buckets in group_entries:
        for bucket in buckets:
            if not isinstance(bucket, dict):
                raise MalformedQuotaError("Each quota bucket must be an object.")
            disabled = bucket.get("disabled")
            if disabled is not None and not isinstance(disabled, bool):
                raise MalformedQuotaError("Bucket `disabled` flag must be a boolean.")
            if disabled is True:
                continue

            bucket_id = _derive_bucket_id(bucket, group_name)
            if bucket_id in seen_ids:
                raise MalformedQuotaError(f"Duplicate quota bucket id: {bucket_id!r}")
            seen_ids.add(bucket_id)

            kind, period_label, duration_mins = _classify_window(bucket, bucket_id)
            used_percent = _extract_used_percent(bucket, bucket_id)
            resets_at = _extract_reset_time(
                bucket,
                used_percent=used_percent,
                window_duration_mins=duration_mins,
                requested_at=requested_at,
            )
            family_label = _derive_family_label(bucket_id, group_name)
            label = f"{family_label} · {period_label}"

            windows.append(
                QuotaWindow(
                    id=bucket_id,
                    kind=kind,
                    label=label,
                    used_percent=used_percent,
                    resets_at=resets_at,
                )
            )

    windows.sort(key=_window_sort_key)
    return tuple(windows)
