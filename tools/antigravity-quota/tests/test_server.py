"""Tests for the read-only localhost HTTP server and T3 HTTP quota source v1 contract."""

from __future__ import annotations

import ast
from datetime import datetime, timedelta, timezone
import http.client
import json
from pathlib import Path
import tempfile
import threading
import unittest

import antigravity_quota.http_server as http_server_mod
from antigravity_quota.cache import persist_failure, persist_success
from antigravity_quota.http_server import ServerConfig, create_server
from antigravity_quota.models import (
    ALLOWED_WINDOW_KINDS,
    PROVIDER_INSTANCE_ID_RE,
    QuotaSnapshot,
    QuotaWindow,
    parse_iso8601_utc,
)


def _assert_valid_t3_v1_response(tc: unittest.TestCase, payload: dict) -> None:
    """Validate strictly against T3 Code's `HttpQuotaResponse` version 1 contract."""
    tc.assertEqual(set(payload.keys()), {"version", "accounts"})
    tc.assertEqual(payload["version"], 1)
    tc.assertIsInstance(payload["accounts"], list)
    tc.assertGreaterEqual(len(payload["accounts"]), 1)
    for account in payload["accounts"]:
        allowed_account_keys = {"id", "label", "providerInstanceId", "windows"}
        tc.assertTrue(set(account.keys()).issubset(allowed_account_keys))
        tc.assertIsInstance(account["id"], str)
        tc.assertTrue(account["id"].strip())
        tc.assertIsInstance(account["label"], str)
        tc.assertTrue(account["label"].strip())
        if "providerInstanceId" in account:
            tc.assertRegex(account["providerInstanceId"], PROVIDER_INSTANCE_ID_RE)
        tc.assertIsInstance(account["windows"], list)
        for win in account["windows"]:
            allowed_win_keys = {"id", "kind", "label", "usedPercent", "resetsAt"}
            tc.assertTrue(set(win.keys()).issubset(allowed_win_keys))
            tc.assertIsInstance(win["id"], str)
            tc.assertTrue(win["id"].strip())
            tc.assertIn(win["kind"], ALLOWED_WINDOW_KINDS)
            tc.assertIsInstance(win["label"], str)
            tc.assertTrue(win["label"].strip())
            tc.assertIsInstance(win["usedPercent"], (int, float))
            tc.assertNotIsInstance(win["usedPercent"], bool)
            tc.assertGreaterEqual(win["usedPercent"], 0.0)
            tc.assertLessEqual(win["usedPercent"], 100.0)
            if "resetsAt" in win:
                parse_iso8601_utc(win["resetsAt"])


class TestHttpQuotaServer(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory(prefix="agq-http-")
        self.tmp = Path(self._tmpdir.name)
        self.cache_path = self.tmp / "snapshot.json"
        self.current_time = datetime(2026, 12, 2, 10, 35, 0, tzinfo=timezone.utc)
        self._servers: list = []

    def tearDown(self) -> None:
        for server, thread in self._servers:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2.0)
        self._tmpdir.cleanup()

    def _start_server(self, config: ServerConfig) -> tuple[str, int]:
        server = create_server(config, clock=lambda: self.current_time)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self._servers.append((server, thread))
        host, port = server.server_address[:2]
        return str(host), int(port)

    def _request(
        self,
        host: str,
        port: int,
        method: str,
        path: str,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], str]:
        conn = http.client.HTTPConnection(host, port, timeout=5.0)
        try:
            conn.request(method, path, headers=headers or {})
            resp = conn.getresponse()
            body = resp.read().decode("utf-8")
            resp_headers = {k.lower(): v for k, v in resp.getheaders()}
            return resp.status, resp_headers, body
        finally:
            conn.close()

    def _seed_snapshot(self) -> QuotaSnapshot:
        snap = QuotaSnapshot(
            refreshed_at="2026-12-02T10:30:00Z",
            cli_version="1.5.21",
            windows=(
                QuotaWindow(
                    id="gemini-5h",
                    kind="session",
                    label="Gemini · 5-hour",
                    used_percent=41.51,
                    resets_at="2026-12-02T15:30:00Z",
                ),
                QuotaWindow(
                    id="3p-weekly",
                    kind="weekly",
                    label="Claude & GPT (shared) · Weekly",
                    used_percent=0.0,
                    resets_at=None,
                ),
            ),
        )
        persist_success(self.cache_path, snap, "2026-12-02T10:30:00Z")
        return snap

    def test_http_server_module_structurally_never_imports_subprocess_or_refresh(self) -> None:
        source = Path(http_server_mod.__file__).read_text(encoding="utf-8")
        tree = ast.parse(source)
        imported_modules: set[str] = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    imported_modules.add(alias.name)
            elif isinstance(node, ast.ImportFrom):
                if node.module:
                    imported_modules.add(node.module)
                for alias in node.names:
                    imported_modules.add(alias.name)
        for forbidden in ("subprocess", "refresh", "run_refresh", "shutil", "os"):
            self.assertNotIn(forbidden, imported_modules)

    def test_get_serves_cached_t3_v1_payload_and_polling_never_runs_cli(self) -> None:
        self._seed_snapshot()
        # Even if a sentinel `agy` existed in PATH, GET must never spawn anything.
        sentinel_marker = self.tmp / "cli_invoked"
        sentinel_bin = self.tmp / "agy"
        sentinel_bin.write_text(
            f"#!/bin/sh\necho ran > {sentinel_marker}\nexit 1\n", encoding="utf-8"
        )
        sentinel_bin.chmod(0o755)

        host, port = self._start_server(
            ServerConfig(
                cache_path=self.cache_path,
                host="127.0.0.1",
                port=0,
                provider_instance_id="antigravity",
                stale_after_mins=60,
            )
        )

        # Repeatedly poll all read-only quota routes.
        for path in ("/quota", "/v1/quota", "/", "/quota", "/quota"):
            status, headers, body = self._request(host, port, "GET", path)
            self.assertEqual(status, 200)
            self.assertEqual(headers["cache-control"], "no-store")
            self.assertEqual(headers["x-quota-freshness"], "fresh")
            self.assertEqual(headers["x-quota-refreshed-at"], "2026-12-02T10:30:00Z")
            self.assertEqual(headers["x-quota-age-seconds"], "300")
            payload = json.loads(body)
            _assert_valid_t3_v1_response(self, payload)
            account = payload["accounts"][0]
            self.assertEqual(account["providerInstanceId"], "antigravity")
            self.assertIn("5m ago", account["label"])
            self.assertEqual(len(account["windows"]), 2)
            self.assertEqual(account["windows"][0]["resetsAt"], "2026-12-02T15:30:00Z")
            self.assertNotIn("resetsAt", account["windows"][1])

        self.assertFalse(sentinel_marker.exists())

    def test_freshness_transitions_to_stale_and_last_refresh_failed(self) -> None:
        self._seed_snapshot()
        host, port = self._start_server(
            ServerConfig(
                cache_path=self.cache_path,
                host="127.0.0.1",
                port=0,
                stale_after_mins=30,
            )
        )

        # Advance clock past stale threshold (2 hours after refresh).
        self.current_time = datetime(2026, 12, 2, 12, 30, 0, tzinfo=timezone.utc)
        status, headers, body = self._request(host, port, "GET", "/quota")
        self.assertEqual(status, 200)
        self.assertEqual(headers["x-quota-freshness"], "stale")
        payload = json.loads(body)
        _assert_valid_t3_v1_response(self, payload)
        self.assertIn("stale", payload["accounts"][0]["label"])
        self.assertIn("2h ago", payload["accounts"][0]["label"])

        # Simulate a failed refresh while keeping last good snapshot.
        persist_failure(
            self.cache_path,
            attempt_at="2026-12-02T12:31:00Z",
            error_code="cli_timeout",
            error_message="Antigravity CLI timed out after 25.0s.",
        )
        self.current_time = datetime(2026, 12, 2, 12, 32, 0, tzinfo=timezone.utc)
        status, headers, body = self._request(host, port, "GET", "/quota")
        self.assertEqual(status, 200)
        self.assertEqual(headers["x-quota-last-refresh-failed"], "true")
        payload = json.loads(body)
        _assert_valid_t3_v1_response(self, payload)
        self.assertIn("last refresh failed", payload["accounts"][0]["label"])
        self.assertEqual(len(payload["accounts"][0]["windows"]), 2)

        # Health endpoint exposes non-secret status metadata.
        h_status, _, h_body = self._request(host, port, "GET", "/healthz")
        self.assertEqual(h_status, 200)
        health = json.loads(h_body)
        self.assertTrue(health["hasSnapshot"])
        self.assertEqual(health["lastErrorCode"], "cli_timeout")

    def test_empty_or_corrupt_cache_returns_503_and_write_methods_return_405(self) -> None:
        host, port = self._start_server(
            ServerConfig(cache_path=self.cache_path, host="127.0.0.1", port=0)
        )

        # Cold start before any manual refresh.
        status, _, body = self._request(host, port, "GET", "/quota")
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(body)["error"], "no_snapshot")

        # Corrupt cache file returns 503 instead of invalid T3 JSON.
        self.cache_path.write_text("{corrupt", encoding="utf-8")
        status, _, body = self._request(host, port, "GET", "/quota")
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(body)["error"], "invalid_cache")

        # Non-read-only HTTP methods are rejected with 405.
        for method in ("POST", "PUT", "PATCH", "DELETE"):
            status, headers, _ = self._request(host, port, method, "/quota")
            self.assertEqual(status, 405)
            self.assertEqual(headers["allow"], "GET, HEAD")

        # Unknown path returns 404.
        status, _, _ = self._request(host, port, "GET", "/unknown")
        self.assertEqual(status, 404)

    def test_optional_bearer_token_and_head_requests(self) -> None:
        self._seed_snapshot()
        host, port = self._start_server(
            ServerConfig(
                cache_path=self.cache_path,
                host="127.0.0.1",
                port=0,
                bearer_token="local-test-token",
            )
        )

        status, headers, _ = self._request(host, port, "GET", "/quota")
        self.assertEqual(status, 401)
        self.assertEqual(headers["www-authenticate"], "Bearer")

        status, _, _ = self._request(
            host, port, "GET", "/quota", headers={"Authorization": "Bearer wrong"}
        )
        self.assertEqual(status, 401)

        status, _, body = self._request(
            host, port, "GET", "/quota", headers={"Authorization": "Bearer local-test-token"}
        )
        self.assertEqual(status, 200)
        _assert_valid_t3_v1_response(self, json.loads(body))

        status, _, body = self._request(
            host, port, "HEAD", "/quota", headers={"Authorization": "Bearer local-test-token"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(body, "")


if __name__ == "__main__":
    unittest.main()
