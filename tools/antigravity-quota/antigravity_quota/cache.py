"""Atomic persistence and validation for normalized non-secret quota cache files."""

from __future__ import annotations

import json
import os
from pathlib import Path
import tempfile
from typing import Any

from .models import CacheError, CacheState, MalformedQuotaError, QuotaSnapshot, sanitize_error_message

MAX_CACHE_BYTES = 256 * 1024


def _reject_json_constant(constant: str) -> Any:
    raise ValueError(f"Non-standard JSON numeric constant in cache: {constant}")


def read_cache(cache_path: Path) -> CacheState | None:
    """Read and validate the persisted cache file. Returns None if file does not exist."""
    if not cache_path.exists():
        return None
    try:
        raw = cache_path.read_bytes()
    except OSError as exc:
        raise CacheError(f"Failed to read cache file: {exc}") from exc
    if len(raw) > MAX_CACHE_BYTES:
        raise CacheError("Cache file exceeds maximum allowed size.")
    try:
        data = json.loads(raw.decode("utf-8"), parse_constant=_reject_json_constant)
    except (UnicodeDecodeError, ValueError) as exc:
        raise CacheError(f"Cache file is not valid JSON: {exc}") from exc
    try:
        return CacheState.from_dict(data)
    except (CacheError, MalformedQuotaError, ValueError) as exc:
        raise CacheError(f"Cache file failed schema validation: {exc}") from exc


def write_cache_atomic(cache_path: Path, state: CacheState) -> None:
    """Atomically write only normalized non-secret quota data with 0600 permissions."""
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(state.to_dict(), indent=2, sort_keys=False) + "\n"
    encoded = serialized.encode("utf-8")

    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb",
            dir=cache_path.parent,
            prefix=f".{cache_path.name}.",
            suffix=".tmp",
            delete=False,
        ) as handle:
            tmp_path = Path(handle.name)
            os.chmod(tmp_path, 0o600)
            handle.write(encoded)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, cache_path)
        tmp_path = None
        _fsync_directory(cache_path.parent)
    finally:
        if tmp_path is not None:
            try:
                tmp_path.unlink()
            except OSError:
                pass


def _fsync_directory(directory: Path) -> None:
    try:
        fd = os.open(directory, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


def persist_success(cache_path: Path, snapshot: QuotaSnapshot, attempt_at: str) -> CacheState:
    """Atomically save a fresh valid snapshot and clear any previous error state."""
    state = CacheState(
        snapshot=snapshot,
        last_attempt_at=attempt_at,
        last_error=None,
        last_error_code=None,
    )
    write_cache_atomic(cache_path, state)
    return state


def persist_failure(
    cache_path: Path,
    *,
    attempt_at: str,
    error_code: str,
    error_message: str,
) -> CacheState:
    """Record refresh failure metadata while strictly preserving any last-good snapshot."""
    existing_snapshot: QuotaSnapshot | None = None
    file_existed = cache_path.exists()
    corrupt_existing = False
    if file_existed:
        try:
            previous = read_cache(cache_path)
            if previous is not None:
                existing_snapshot = previous.snapshot
        except CacheError:
            corrupt_existing = True

    state = CacheState(
        snapshot=existing_snapshot,
        last_attempt_at=attempt_at,
        last_error=sanitize_error_message(error_message),
        last_error_code=error_code,
    )
    if not corrupt_existing:
        write_cache_atomic(cache_path, state)
    return state
