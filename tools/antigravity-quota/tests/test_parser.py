"""Unit tests for official `agy -p /usage --output-format json` parsing and validation."""

from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import unittest

from antigravity_quota.models import (
    AuthFailureError,
    CliVersionError,
    MalformedQuotaError,
    ModelTurnError,
    sanitize_error_message,
    validate_provider_instance_id,
)
from antigravity_quota.parser import (
    ensure_supported_cli_version,
    output_looks_signed_out,
    output_shows_model_turn,
    parse_usage_stdout,
)

FIXTURES = Path(__file__).parent / "fixtures"


class TestCliVersionParsing(unittest.TestCase):
    def test_accepts_minimum_and_newer_versions(self) -> None:
        self.assertEqual(ensure_supported_cli_version("1.1.11"), "1.1.11")
        self.assertEqual(ensure_supported_cli_version("agy v1.5.14\n"), "1.5.14")
        self.assertEqual(ensure_supported_cli_version("antigravity-cli 1.5.21 (linux/amd64)"), "1.5.21")
        self.assertEqual(ensure_supported_cli_version("v2.0.0-beta.1"), "2.0.0")

    def test_rejects_old_or_unparseable_versions(self) -> None:
        for raw in ("1.1.10", "v1.0.99", "0.9.5", "agy dev", ""):
            with self.subTest(raw=raw):
                with self.assertRaises(CliVersionError):
                    ensure_supported_cli_version(raw)


class TestUsageParserFixtures(unittest.TestCase):
    def test_official_standard_fixture_with_startup_noise(self) -> None:
        raw = (FIXTURES / "usage_official_standard.json").read_text(encoding="utf-8")
        noisy = f"Notice: checking subscription quota...\n{raw}\nDone.\n"
        requested_at = datetime(2026, 1, 15, 10, 30, 0, tzinfo=timezone.utc)

        windows = parse_usage_stdout(noisy, requested_at=requested_at)

        # Disabled bucket skipped; canonical ordering puts gemini before 3p, 5h before weekly.
        self.assertEqual([w.id for w in windows], ["gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly"])

        self.assertEqual(windows[0].kind, "session")
        self.assertEqual(windows[0].label, "Gemini · 5-hour")
        self.assertAlmostEqual(windows[0].used_percent, 35.0)
        self.assertEqual(windows[0].resets_at, "2026-01-15T15:00:00Z")

        self.assertEqual(windows[1].kind, "weekly")
        self.assertEqual(windows[1].label, "Gemini · Weekly")
        self.assertAlmostEqual(windows[1].used_percent, 20.0)
        self.assertEqual(windows[1].resets_at, "2026-01-22T09:00:00Z")

        # Epoch-zero sentinel resets on unused 100% pools are omitted.
        self.assertEqual(windows[2].label, "Claude & GPT (shared) · 5-hour")
        self.assertEqual(windows[2].used_percent, 0.0)
        self.assertIsNone(windows[2].resets_at)

        self.assertEqual(windows[3].label, "Claude & GPT (shared) · Weekly")
        self.assertEqual(windows[3].used_percent, 0.0)
        self.assertIsNone(windows[3].resets_at)

    def test_nested_output_and_content_blocks(self) -> None:
        raw = (FIXTURES / "usage_nested_output_content.json").read_text(encoding="utf-8")
        windows = parse_usage_stdout(raw)

        self.assertEqual([w.id for w in windows], ["gemini-argon-5h", "gemini-carbon-weekly"])
        self.assertEqual(windows[0].label, "Gemini Argon · 5-hour")
        self.assertEqual(windows[0].used_percent, 25.0)
        self.assertEqual(windows[0].resets_at, "2026-12-02T18:00:00Z")

        self.assertEqual(windows[1].label, "Gemini Carbon · Weekly")
        self.assertEqual(windows[1].used_percent, 33.5)
        self.assertEqual(windows[1].resets_at, "2026-12-09T00:00:00Z")

    def test_nested_command_output_json_string_and_synthesized_id(self) -> None:
        payload = {
            "status": "SUCCESS",
            "num_turns": 0,
            "command": {
                "name": "usage",
                "output": json.dumps(
                    {
                        "data": {
                            "groups": [
                                {
                                    "name": "Gemini Models",
                                    "buckets": [
                                        {
                                            "window": "5h",
                                            "remaining_fraction": 0.4,
                                            "reset_time": "2026-12-02T16:00:00+02:00",
                                        }
                                    ],
                                }
                            ]
                        }
                    }
                ),
            },
        }
        windows = parse_usage_stdout(json.dumps(payload))
        self.assertEqual(len(windows), 1)
        self.assertEqual(windows[0].id, "gemini-5h")
        self.assertEqual(windows[0].kind, "session")
        self.assertEqual(windows[0].used_percent, 60.0)
        self.assertEqual(windows[0].resets_at, "2026-12-02T14:00:00Z")

    def test_untouched_rolling_reset_omitted_but_active_reset_retained(self) -> None:
        raw = (FIXTURES / "usage_untouched_rolling_reset.json").read_text(encoding="utf-8")
        requested_at = datetime(2026, 12, 2, 10, 0, 0, tzinfo=timezone.utc)
        windows = parse_usage_stdout(raw, requested_at=requested_at)

        self.assertEqual(len(windows), 2)
        # 5h bucket has remaining_fraction=1, no description, and reset == now + 5h -> sentinel omitted.
        self.assertEqual(windows[0].id, "gemini-argon-5h")
        self.assertIsNone(windows[0].resets_at)
        # Weekly bucket has explicit description -> reset retained.
        self.assertEqual(windows[1].id, "gemini-argon-weekly")
        self.assertEqual(windows[1].resets_at, "2026-12-09T10:00:00Z")

    def test_rejects_model_turn_fixture_and_variants(self) -> None:
        raw = (FIXTURES / "usage_model_turn.json").read_text(encoding="utf-8")
        self.assertTrue(output_shows_model_turn(raw))
        with self.assertRaises(ModelTurnError):
            parse_usage_stdout(raw)

        # Non-empty conversation_id alone must also be rejected even if num_turns == 0.
        conv_only = json.dumps(
            {
                "status": "SUCCESS",
                "num_turns": 0,
                "conversation_id": "conv-123",
                "command": {
                    "name": "usage",
                    "data": {"groups": [{"name": "Gemini", "buckets": [{"id": "gemini-5h", "window": "5h", "remaining_fraction": 0.5}]}]},
                },
            }
        )
        self.assertTrue(output_shows_model_turn(conv_only))
        with self.assertRaises(ModelTurnError):
            parse_usage_stdout(conv_only)

        # Model turn nested inside `content` text JSON is also caught.
        nested_turn = json.dumps(
            {
                "status": "SUCCESS",
                "content": [{"type": "text", "text": json.dumps({"num_turns": 1, "response": "hi"})}],
            }
        )
        self.assertTrue(output_shows_model_turn(nested_turn))
        with self.assertRaises(ModelTurnError):
            parse_usage_stdout(nested_turn)

    def test_rejects_auth_error_fixture_and_structured_agy_error(self) -> None:
        raw = (FIXTURES / "usage_auth_error.json").read_text(encoding="utf-8")
        with self.assertRaises(AuthFailureError):
            parse_usage_stdout(raw)

        self.assertTrue(
            output_looks_signed_out('AGY_ERROR: {"status": "UNAUTHENTICATED", "error_code": 401}')
        )
        self.assertFalse(
            output_looks_signed_out('{"status": "SUCCESS", "command": {"name": "usage"}}')
        )

    def test_rejects_invalid_values_never_guesses(self) -> None:
        raw = (FIXTURES / "usage_invalid_fraction.json").read_text(encoding="utf-8")
        with self.assertRaises(MalformedQuotaError):
            parse_usage_stdout(raw)

        bad_cases = [
            # Negative fraction
            {"id": "gemini-5h", "window": "5h", "remaining_fraction": -0.1},
            # Non-numeric percentage
            {"id": "gemini-5h", "window": "5h", "remaining_fraction": "50%"},
            # Boolean masquerading as int
            {"id": "gemini-5h", "window": "5h", "remaining_fraction": True},
            # Missing percentage entirely
            {"id": "gemini-5h", "window": "5h"},
            # Out-of-range percentage
            {"id": "gemini-5h", "window": "5h", "used_percentage": 101.0},
            # Conflicting percentage fields
            {"id": "gemini-5h", "window": "5h", "remaining_fraction": 0.9, "used_percentage": 50.0},
        ]
        for bucket in bad_cases:
            with self.subTest(bucket=bucket):
                envelope = {
                    "status": "SUCCESS",
                    "num_turns": 0,
                    "command": {"name": "usage", "data": {"groups": [{"name": "Gemini", "buckets": [bucket]}]}},
                }
                with self.assertRaises(MalformedQuotaError):
                    parse_usage_stdout(json.dumps(envelope))

    def test_rejects_nan_infinity_duplicates_empty_and_wrong_command(self) -> None:
        nan_json = '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":NaN}]}]}}}'
        with self.assertRaises(MalformedQuotaError):
            parse_usage_stdout(nan_json)

        dup = json.dumps(
            {
                "status": "SUCCESS",
                "command": {
                    "name": "usage",
                    "data": {
                        "groups": [
                            {
                                "name": "Gemini",
                                "buckets": [
                                    {"id": "gemini-5h", "window": "5h", "remaining_fraction": 0.5},
                                    {"id": "gemini-5h", "window": "5h", "remaining_fraction": 0.6},
                                ],
                            }
                        ]
                    },
                },
            }
        )
        with self.assertRaises(MalformedQuotaError):
            parse_usage_stdout(dup)

        empty_groups = json.dumps(
            {"status": "SUCCESS", "command": {"name": "usage", "data": {"groups": []}}}
        )
        with self.assertRaises(MalformedQuotaError):
            parse_usage_stdout(empty_groups)

        wrong_cmd = json.dumps(
            {
                "status": "SUCCESS",
                "command": {
                    "name": "credits",
                    "data": {"groups": [{"name": "Gemini", "buckets": [{"id": "g-5h", "window": "5h", "remaining_fraction": 0.5}]}]},
                },
            }
        )
        with self.assertRaises(MalformedQuotaError):
            parse_usage_stdout(wrong_cmd)

    def test_omits_unparseable_or_naive_reset_timestamps_without_guessing(self) -> None:
        envelope = {
            "status": "SUCCESS",
            "num_turns": 0,
            "command": {
                "name": "usage",
                "data": {
                    "groups": [
                        {
                            "name": "Gemini Models",
                            "buckets": [
                                {
                                    "id": "gemini-5h",
                                    "window": "5h",
                                    "remaining_fraction": 0.5,
                                    "reset_time": "not-a-timestamp",
                                },
                                {
                                    "id": "gemini-weekly",
                                    "window": "weekly",
                                    "remaining_fraction": 0.8,
                                    "reset_time": "2026-12-09T09:00:00",  # naive, no tz
                                },
                            ],
                        }
                    ]
                },
            },
        }
        windows = parse_usage_stdout(json.dumps(envelope))
        self.assertEqual(len(windows), 2)
        self.assertIsNone(windows[0].resets_at)
        self.assertIsNone(windows[1].resets_at)

    def test_provider_instance_id_and_error_sanitization(self) -> None:
        self.assertEqual(validate_provider_instance_id("antigravity"), "antigravity")
        self.assertEqual(validate_provider_instance_id("work_ag-1"), "work_ag-1")
        self.assertIsNone(validate_provider_instance_id(""))
        with self.assertRaises(ValueError):
            validate_provider_instance_id("123-starts-with-digit")
        with self.assertRaises(ValueError):
            validate_provider_instance_id("bad slug with spaces")

        sanitized = sanitize_error_message(
            "Please visit https://accounts.google.com/o/oauth2/auth?code=abc Bearer secret-xyz-123"
        )
        self.assertNotIn("https://", sanitized)
        self.assertNotIn("secret-xyz-123", sanitized)
        self.assertIn("[redacted-url]", sanitized)


if __name__ == "__main__":
    unittest.main()
