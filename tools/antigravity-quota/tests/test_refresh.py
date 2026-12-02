"""End-to-end tests for manual `refresh` using mock CLI binaries (never invokes real `agy`)."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import textwrap
import time
import unittest

from antigravity_quota.cache import read_cache
from antigravity_quota.models import (
    AuthFailureError,
    CliTimeoutError,
    CliVersionError,
    MalformedQuotaError,
    ModelTurnError,
)
from antigravity_quota.refresh import run_refresh

FIXTURES = Path(__file__).parent / "fixtures"


def _write_mock_agy(directory: Path, name: str, script_body: str) -> Path:
    script = directory / name
    content = f"#!{sys.executable}\n" + textwrap.dedent(script_body)
    script.write_text(content, encoding="utf-8")
    script.chmod(0o755)
    return script


class TestManualRefresh(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory(prefix="agq-test-")
        self.tmp = Path(self._tmpdir.name)
        self.cache_path = self.tmp / "state" / "snapshot.json"
        self.standard_fixture = (FIXTURES / "usage_official_standard.json").read_text(
            encoding="utf-8"
        )

    def tearDown(self) -> None:
        self._tmpdir.cleanup()

    def test_happy_path_persists_normalized_non_secret_cache_and_sanitizes_env(self) -> None:
        env_log = self.tmp / "captured.json"
        mock_agy = _write_mock_agy(
            self.tmp,
            "mock_agy_ok",
            f"""
            import json, os, sys
            if sys.argv[1:] == ["--version"]:
                print("agy v1.5.21")
                sys.exit(0)
            stdin_closed = False
            try:
                data = sys.stdin.read()
                stdin_closed = (data == "")
            except Exception:
                stdin_closed = True
            with open({str(env_log)!r}, "w", encoding="utf-8") as fh:
                json.dump({{
                    "argv": sys.argv[1:],
                    "stdin_closed": stdin_closed,
                    "env": dict(os.environ),
                }}, fh)
            print({self.standard_fixture!r})
            """,
        )

        fixed_now = datetime(2026, 12, 2, 10, 30, 0, tzinfo=timezone.utc)
        state = run_refresh(
            self.cache_path,
            agy_bin=str(mock_agy),
            base_env={
                "PATH": os.environ.get("PATH", ""),
                "HOME": str(self.tmp),
                "GEMINI_API_KEY": "secret-api-key",
                "GOOGLE_API_KEY": "secret-google-key",
                "SSH_CONNECTION": "127.0.0.1 1 127.0.0.1 22",
                "SSH_AUTH_SOCK": "/tmp/agent.sock",
                "ANTIGRAVITY_LS_ADDRESS": "127.0.0.1:9999",
                "AGY_CUSTOM_VAR": "should-be-stripped",
            },
            now=fixed_now,
        )

        self.assertIsNotNone(state.snapshot)
        assert state.snapshot is not None
        self.assertEqual(state.snapshot.cli_version, "1.5.21")
        self.assertEqual(state.snapshot.refreshed_at, "2026-12-02T10:30:00Z")
        self.assertEqual(len(state.snapshot.windows), 4)
        self.assertIsNone(state.last_error)

        # Verify subprocess invocation arguments, closed stdin, and stripped env.
        captured = json.loads(env_log.read_text(encoding="utf-8"))
        self.assertEqual(captured["argv"], ["-p", "/usage", "--output-format", "json"])
        self.assertTrue(captured["stdin_closed"])
        child_env = captured["env"]
        self.assertEqual(child_env.get("AGY_CLI_DISABLE_AUTO_UPDATE"), "true")
        self.assertEqual(child_env.get("BROWSER"), "none")
        for forbidden in (
            "GEMINI_API_KEY",
            "GOOGLE_API_KEY",
            "SSH_CONNECTION",
            "SSH_AUTH_SOCK",
            "ANTIGRAVITY_LS_ADDRESS",
            "AGY_CUSTOM_VAR",
        ):
            self.assertNotIn(forbidden, child_env)

        # Verify persisted cache permissions (0600) and zero secret leakage.
        mode = stat.S_IMODE(self.cache_path.stat().st_mode)
        self.assertEqual(mode, 0o600)
        raw_cache = self.cache_path.read_text(encoding="utf-8")
        self.assertNotIn("secret-api-key", raw_cache)
        self.assertNotIn("conversation_id", raw_cache)
        self.assertNotIn("gemini-disabled", raw_cache)

        reloaded = read_cache(self.cache_path)
        self.assertEqual(reloaded, state)

    def test_old_cli_rejected_before_running_usage_and_preserves_last_good(self) -> None:
        # Seed a good snapshot first.
        good_agy = _write_mock_agy(
            self.tmp,
            "mock_agy_good",
            f"""
            import sys
            if sys.argv[1:] == ["--version"]:
                print("agy 1.5.14")
                sys.exit(0)
            print({self.standard_fixture!r})
            """,
        )
        t0 = datetime(2026, 12, 2, 10, 0, 0, tzinfo=timezone.utc)
        first = run_refresh(self.cache_path, agy_bin=str(good_agy), now=t0)
        assert first.snapshot is not None

        # Now try with an old CLI (< 1.1.11); create marker if `/usage` is ever invoked.
        usage_marker = self.tmp / "usage_was_called"
        old_agy = _write_mock_agy(
            self.tmp,
            "mock_agy_old",
            f"""
            import pathlib, sys
            if sys.argv[1:] == ["--version"]:
                print("agy v1.1.10")
                sys.exit(0)
            pathlib.Path({str(usage_marker)!r}).write_text("SHOULD NOT RUN")
            sys.exit(0)
            """,
        )

        t1 = datetime(2026, 12, 2, 10, 15, 0, tzinfo=timezone.utc)
        with self.assertRaises(CliVersionError):
            run_refresh(self.cache_path, agy_bin=str(old_agy), now=t1)

        self.assertFalse(usage_marker.exists(), "/usage must never execute on agy < 1.1.11")
        preserved = read_cache(self.cache_path)
        assert preserved is not None
        self.assertEqual(preserved.snapshot, first.snapshot)
        self.assertEqual(preserved.last_attempt_at, "2026-12-02T10:15:00Z")
        self.assertEqual(preserved.last_error_code, "cli_version_error")
        self.assertIsNotNone(preserved.last_error)

    def test_timeout_kills_process_and_preserves_last_good(self) -> None:
        good_agy = _write_mock_agy(
            self.tmp,
            "mock_agy_good_t",
            f"""
            import sys
            if sys.argv[1:] == ["--version"]:
                print("1.5.18")
                sys.exit(0)
            print({self.standard_fixture!r})
            """,
        )
        first = run_refresh(
            self.cache_path,
            agy_bin=str(good_agy),
            now=datetime(2026, 12, 2, 10, 0, 0, tzinfo=timezone.utc),
        )
        assert first.snapshot is not None

        slow_agy = _write_mock_agy(
            self.tmp,
            "mock_agy_slow",
            """
            import sys, time
            if sys.argv[1:] == ["--version"]:
                print("1.5.18")
                sys.exit(0)
            time.sleep(30)
            """,
        )

        started = time.monotonic()
        with self.assertRaises(CliTimeoutError):
            run_refresh(
                self.cache_path,
                agy_bin=str(slow_agy),
                usage_timeout_seconds=0.4,
                now=datetime(2026, 12, 2, 10, 20, 0, tzinfo=timezone.utc),
            )
        elapsed = time.monotonic() - started
        self.assertLess(elapsed, 3.0)

        preserved = read_cache(self.cache_path)
        assert preserved is not None
        self.assertEqual(preserved.snapshot, first.snapshot)
        self.assertEqual(preserved.last_error_code, "cli_timeout")

    def test_interactive_signin_prompt_aborts_immediately_without_waiting_for_timeout(self) -> None:
        signin_agy = _write_mock_agy(
            self.tmp,
            "mock_agy_signin",
            """
            import sys, time
            if sys.argv[1:] == ["--version"]:
                print("1.5.20")
                sys.exit(0)
            sys.stderr.write("Authentication required. Please visit the URL to log in:\\nhttps://accounts.google.com/secret\\n")
            sys.stderr.flush()
            time.sleep(30)
            """,
        )

        started = time.monotonic()
        with self.assertRaises(AuthFailureError):
            run_refresh(
                self.cache_path,
                agy_bin=str(signin_agy),
                usage_timeout_seconds=10.0,
                now=datetime(2026, 12, 2, 10, 5, 0, tzinfo=timezone.utc),
            )
        elapsed = time.monotonic() - started
        self.assertLess(elapsed, 2.5, "Interactive sign-in prompt should abort immediately")

        state = read_cache(self.cache_path)
        assert state is not None
        self.assertIsNone(state.snapshot)
        self.assertEqual(state.last_error_code, "auth_failure")
        # Ensure login URL was never persisted in cache.
        self.assertNotIn("accounts.google.com", self.cache_path.read_text(encoding="utf-8"))

    def test_model_turn_and_invalid_values_preserve_last_good(self) -> None:
        good_agy = _write_mock_agy(
            self.tmp,
            "mock_agy_seed",
            f"""
            import sys
            if sys.argv[1:] == ["--version"]:
                print("1.5.20")
                sys.exit(0)
            print({self.standard_fixture!r})
            """,
        )
        first = run_refresh(
            self.cache_path,
            agy_bin=str(good_agy),
            now=datetime(2026, 12, 2, 10, 0, 0, tzinfo=timezone.utc),
        )

        model_turn_raw = (FIXTURES / "usage_model_turn.json").read_text(encoding="utf-8")
        turn_agy = _write_mock_agy(
            self.tmp,
            "mock_agy_turn",
            f"""
            import sys
            if sys.argv[1:] == ["--version"]:
                print("1.5.20")
                sys.exit(0)
            print({model_turn_raw!r})
            """,
        )
        with self.assertRaises(ModelTurnError):
            run_refresh(
                self.cache_path,
                agy_bin=str(turn_agy),
                now=datetime(2026, 12, 2, 10, 10, 0, tzinfo=timezone.utc),
            )
        after_turn = read_cache(self.cache_path)
        assert after_turn is not None
        self.assertEqual(after_turn.snapshot, first.snapshot)
        self.assertEqual(after_turn.last_error_code, "model_turn_rejected")

        invalid_raw = (FIXTURES / "usage_invalid_fraction.json").read_text(encoding="utf-8")
        invalid_agy = _write_mock_agy(
            self.tmp,
            "mock_agy_invalid",
            f"""
            import sys
            if sys.argv[1:] == ["--version"]:
                print("1.5.20")
                sys.exit(0)
            print({invalid_raw!r})
            """,
        )
        with self.assertRaises(MalformedQuotaError):
            run_refresh(
                self.cache_path,
                agy_bin=str(invalid_agy),
                now=datetime(2026, 12, 2, 10, 15, 0, tzinfo=timezone.utc),
            )
        after_invalid = read_cache(self.cache_path)
        assert after_invalid is not None
        self.assertEqual(after_invalid.snapshot, first.snapshot)
        self.assertEqual(after_invalid.last_error_code, "malformed_quota")


if __name__ == "__main__":
    unittest.main()
