"""CLI entry point tests for `refresh` and `show` subcommands (mock CLI only)."""

from __future__ import annotations

import io
import json
from pathlib import Path
import sys
import tempfile
import textwrap
import unittest
from unittest.mock import patch

from antigravity_quota.cli import main

FIXTURES = Path(__file__).parent / "fixtures"


class TestCliSubcommands(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory(prefix="agq-cli-")
        self.tmp = Path(self._tmpdir.name)
        self.cache_path = self.tmp / "snapshot.json"

    def tearDown(self) -> None:
        self._tmpdir.cleanup()

    def test_cli_refresh_then_show_produces_valid_t3_v1_json(self) -> None:
        fixture = (FIXTURES / "usage_nested_output_content.json").read_text(encoding="utf-8")
        mock_agy = self.tmp / "mock_agy"
        mock_agy.write_text(
            f"#!{sys.executable}\n"
            + textwrap.dedent(
                f"""
                import sys
                if sys.argv[1:] == ["--version"]:
                    print("agy v1.5.21")
                    sys.exit(0)
                print({fixture!r})
                """
            ),
            encoding="utf-8",
        )
        mock_agy.chmod(0o755)

        out = io.StringIO()
        err = io.StringIO()
        with patch("sys.stdout", out), patch("sys.stderr", err):
            rc = main(
                [
                    "refresh",
                    "--cache",
                    str(self.cache_path),
                    "--agy-bin",
                    str(mock_agy),
                    "--json",
                ]
            )
        self.assertEqual(rc, 0, err.getvalue())
        cache_doc = json.loads(out.getvalue())
        self.assertEqual(cache_doc["cacheVersion"], 1)
        self.assertEqual(len(cache_doc["snapshot"]["windows"]), 2)

        out2 = io.StringIO()
        err2 = io.StringIO()
        with patch("sys.stdout", out2), patch("sys.stderr", err2):
            rc2 = main(
                [
                    "show",
                    "--cache",
                    str(self.cache_path),
                    "--provider-instance-id",
                    "antigravity",
                ]
            )
        self.assertEqual(rc2, 0, err2.getvalue())
        t3_doc = json.loads(out2.getvalue())
        self.assertEqual(t3_doc["version"], 1)
        self.assertEqual(t3_doc["accounts"][0]["providerInstanceId"], "antigravity")
        self.assertEqual(
            [w["id"] for w in t3_doc["accounts"][0]["windows"]],
            ["gemini-argon-5h", "gemini-carbon-weekly"],
        )

    def test_cli_refresh_returns_nonzero_on_old_cli(self) -> None:
        old_agy = self.tmp / "mock_old_agy"
        old_agy.write_text(
            f"#!{sys.executable}\nimport sys\nprint('1.1.10')\n", encoding="utf-8"
        )
        old_agy.chmod(0o755)

        out = io.StringIO()
        err = io.StringIO()
        with patch("sys.stdout", out), patch("sys.stderr", err):
            rc = main(["refresh", "--cache", str(self.cache_path), "--agy-bin", str(old_agy)])
        self.assertEqual(rc, 1)
        self.assertIn("cli_version_error", err.getvalue())


if __name__ == "__main__":
    unittest.main()
