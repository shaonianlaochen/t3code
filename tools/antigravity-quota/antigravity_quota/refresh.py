"""Manual-only Antigravity CLI runner that refreshes the local normalized quota cache.

This module is strictly invoked by the manual `refresh` command and is never imported
by the HTTP serving layer.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import selectors
import time
from typing import Any, Mapping

from .cache import persist_failure, persist_success
from .models import (
    AuthFailureError,
    CacheState,
    CliTimeoutError,
    CliVersionError,
    MalformedQuotaError,
    ModelTurnError,
    QuotaError,
    QuotaSnapshot,
    format_iso8601_utc,
)
from .parser import (
    contains_interactive_sign_in_prompt,
    ensure_supported_cli_version,
    output_looks_signed_out,
    output_shows_model_turn,
    parse_usage_stdout,
)

DEFAULT_VERSION_TIMEOUT_SECONDS = 5.0
DEFAULT_USAGE_TIMEOUT_SECONDS = 25.0
MAX_VERSION_OUTPUT_BYTES = 16 * 1024
MAX_USAGE_OUTPUT_BYTES = 512 * 1024

REMOVED_ENV_KEYS: frozenset[str] = frozenset(
    {
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "GOOGLE_APPLICATION_CREDENTIALS",
        "GOOGLE_CLOUD_PROJECT",
        "GOOGLE_CLOUD_LOCATION",
        "GOOGLE_CLOUD_QUOTA_PROJECT",
        "GOOGLE_GENAI_USE_VERTEXAI",
        "GCLOUD_PROJECT",
        "CLOUDSDK_CORE_PROJECT",
        "GEMINI_HOME",
        "BROWSER",
        "ELECTRON_RUN_AS_NODE",
        "CHROME_CRASHPAD_PIPE_NAME",
        "SSH_CONNECTION",
        "SSH_CLIENT",
        "SSH_TTY",
        "SSH_AUTH_SOCK",
    }
)


@dataclass(frozen=True, slots=True)
class CommandResult:
    returncode: int
    stdout: str
    stderr: str
    aborted_for_signin: bool


def build_sanitized_env(
    base_env: Mapping[str, str] | None = None,
    *,
    home_dir: str | Path | None = None,
    gemini_home: str | Path | None = None,
) -> dict[str, str]:
    """Build a sanitized environment for invoking the official `agy` CLI."""
    source = os.environ if base_env is None else base_env
    env: dict[str, str] = {}
    for key, value in source.items():
        upper = key.upper()
        if (
            upper in REMOVED_ENV_KEYS
            or upper.startswith("ANTIGRAVITY_")
            or upper.startswith("AGY_")
        ):
            continue
        env[key] = value

    if home_dir is not None:
        env["HOME"] = str(home_dir)
    if gemini_home is not None:
        env["GEMINI_HOME"] = str(gemini_home)

    # Suppress background self-updates and prevent interactive browser launches.
    env["AGY_CLI_DISABLE_AUTO_UPDATE"] = "true"
    env["BROWSER"] = "none"
    env["MSYS_NO_PATHCONV"] = "1"
    return env


def _terminate_process_group(proc: subprocess.Popen[bytes]) -> None:
    """Terminate a child process (and its process group on POSIX) cleanly."""
    if proc.poll() is not None:
        return
    try:
        if os.name == "posix":
            os.killpg(proc.pid, signal.SIGTERM)
        else:
            proc.terminate()
    except OSError:
        pass
    try:
        proc.wait(timeout=0.5)
        return
    except subprocess.TimeoutExpired:
        pass
    try:
        if os.name == "posix":
            os.killpg(proc.pid, signal.SIGKILL)
        else:
            proc.kill()
    except OSError:
        pass
    try:
        proc.wait(timeout=1.0)
    except subprocess.TimeoutExpired:
        pass


def _run_bounded_command(
    argv: list[str],
    *,
    env: Mapping[str, str],
    cwd: str | Path,
    timeout_seconds: float,
    max_output_bytes: int,
    abort_on_interactive_signin: bool = False,
) -> CommandResult:
    """Run a subprocess with closed stdin, bounded memory, and a strict wall-clock timeout."""
    if timeout_seconds <= 0:
        raise ValueError("timeout_seconds must be positive")

    try:
        proc = subprocess.Popen(
            argv,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=0,
            cwd=str(cwd),
            env=dict(env),
            shell=False,
            start_new_session=(os.name == "posix"),
        )
    except OSError as exc:
        raise CliVersionError(f"Could not execute Antigravity CLI: {exc}") from exc

    buffers = [bytearray(), bytearray()]
    deadline = time.monotonic() + timeout_seconds
    aborted = False
    assert proc.stdout is not None and proc.stderr is not None
    try:
        with proc.stdout, proc.stderr, selectors.DefaultSelector() as selector:
            selector.register(proc.stdout, selectors.EVENT_READ, 0)
            selector.register(proc.stderr, selectors.EVENT_READ, 1)
            while selector.get_map():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise subprocess.TimeoutExpired(argv, timeout_seconds)
                for key, _ in selector.select(remaining):
                    chunk = os.read(key.fd, 4096)
                    if not chunk:
                        selector.unregister(key.fileobj)
                        continue
                    buffer = buffers[key.data]
                    if len(buffer) + len(chunk) > max_output_bytes:
                        raise MalformedQuotaError("Antigravity CLI output exceeded the size limit.")
                    buffer.extend(chunk)
                    if key.data == 1 and abort_on_interactive_signin and contains_interactive_sign_in_prompt(
                        buffer.decode("utf-8", errors="replace")
                    ):
                        aborted = True
                        break
                if aborted:
                    break
            if not aborted:
                proc.wait(timeout=max(0, deadline - time.monotonic()))
    except subprocess.TimeoutExpired as exc:
        raise CliTimeoutError(
            f"Antigravity CLI timed out after {timeout_seconds:.1f}s."
        ) from exc
    finally:
        _terminate_process_group(proc)

    return CommandResult(
        returncode=proc.returncode if proc.returncode is not None else -1,
        stdout=buffers[0].decode("utf-8", errors="replace"),
        stderr=buffers[1].decode("utf-8", errors="replace"),
        aborted_for_signin=aborted,
    )


def resolve_agy_executable(agy_bin: str = "agy", env: Mapping[str, str] | None = None) -> str:
    """Resolve the official `agy` CLI binary path without modifying system settings."""
    if os.path.sep in agy_bin or (os.path.altsep and os.path.altsep in agy_bin):
        candidate = Path(agy_bin)
        if not candidate.is_file() or not os.access(candidate, os.X_OK):
            raise CliVersionError(f"Antigravity CLI executable not found or not executable: {agy_bin}")
        return os.path.abspath(str(candidate))
    path_env = (env or os.environ).get("PATH")
    resolved = shutil.which(agy_bin, path=path_env)
    if not resolved:
        raise CliVersionError(f"Antigravity CLI `{agy_bin}` was not found in PATH.")
    return os.path.abspath(resolved)


def run_refresh(
    cache_path: Path,
    *,
    agy_bin: str = "agy",
    version_timeout_seconds: float = DEFAULT_VERSION_TIMEOUT_SECONDS,
    usage_timeout_seconds: float = DEFAULT_USAGE_TIMEOUT_SECONDS,
    base_env: Mapping[str, str] | None = None,
    home_dir: str | Path | None = None,
    gemini_home: str | Path | None = None,
    now: datetime | None = None,
) -> CacheState:
    """Manually refresh Antigravity quota via `agy -p /usage --output-format json`.

    Verifies `agy --version >= 1.1.11` before invoking `/usage`. Atomically writes only
    normalized non-secret quota data on success and preserves the last good snapshot on failure.
    """
    requested_at = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    attempt_at = format_iso8601_utc(requested_at)

    try:
        env = build_sanitized_env(base_env, home_dir=home_dir, gemini_home=gemini_home)
        executable = resolve_agy_executable(agy_bin, env=env)

        with tempfile.TemporaryDirectory(prefix="antigravity-quota-") as temp_cwd:
            try:
                version_result = _run_bounded_command(
                    [executable, "--version"],
                    env=env,
                    cwd=temp_cwd,
                    timeout_seconds=version_timeout_seconds,
                    max_output_bytes=MAX_VERSION_OUTPUT_BYTES,
                    abort_on_interactive_signin=False,
                )
            except CliTimeoutError as exc:
                raise CliTimeoutError(
                    f"Antigravity CLI `--version` timed out after {version_timeout_seconds:.1f}s."
                ) from exc

            if version_result.returncode != 0:
                raise CliVersionError(
                    f"Antigravity CLI `--version` failed with exit code {version_result.returncode}."
                )

            cli_version = ensure_supported_cli_version(
                f"{version_result.stdout}\n{version_result.stderr}"
            )

            usage_result = _run_bounded_command(
                [executable, "-p", "/usage", "--output-format", "json"],
                env=env,
                cwd=temp_cwd,
                timeout_seconds=usage_timeout_seconds,
                max_output_bytes=MAX_USAGE_OUTPUT_BYTES,
                abort_on_interactive_signin=True,
            )

        if usage_result.aborted_for_signin:
            raise AuthFailureError(
                "Antigravity CLI requires interactive sign-in; run `agy login` first."
            )

        if output_shows_model_turn(usage_result.stdout):
            raise ModelTurnError(
                "Rejected Antigravity CLI output: `/usage` executed as a model turn."
            )

        if output_looks_signed_out(usage_result.stderr) or output_looks_signed_out(
            usage_result.stdout
        ):
            raise AuthFailureError(
                "Antigravity CLI is not authenticated; sign in with `agy login`."
            )

        if usage_result.returncode != 0:
            # Parse stdout first so structured CLI error envelopes preserve their reason.
            try:
                parse_usage_stdout(usage_result.stdout, requested_at=requested_at)
            except QuotaError:
                raise
            raise MalformedQuotaError(
                f"Antigravity CLI `/usage` exited with status {usage_result.returncode}."
            )

        windows = parse_usage_stdout(usage_result.stdout, requested_at=requested_at)
        completed_at = format_iso8601_utc(
            requested_at if now is not None else datetime.now(timezone.utc)
        )
        snapshot = QuotaSnapshot(
            refreshed_at=completed_at,
            windows=windows,
            cli_version=cli_version,
        )
        return persist_success(cache_path, snapshot, completed_at)

    except QuotaError as exc:
        persist_failure(
            cache_path,
            attempt_at=attempt_at,
            error_code=exc.code,
            error_message=str(exc),
        )
        raise
