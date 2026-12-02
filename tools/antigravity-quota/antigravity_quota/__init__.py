"""Local manual-refresh Antigravity quota cache and read-only T3 HTTP quota source."""

from __future__ import annotations

MIN_CLI_VERSION: tuple[int, int, int] = (1, 1, 11)
HTTP_QUOTA_SCHEMA_VERSION: int = 1
CACHE_SCHEMA_VERSION: int = 1
DEFAULT_ACCOUNT_ID: str = "antigravity-local"
DEFAULT_ACCOUNT_LABEL: str = "Antigravity"
DEFAULT_PROVIDER_INSTANCE_ID: str = "antigravity"
DEFAULT_HOST: str = "127.0.0.1"
DEFAULT_PORT: int = 8787
DEFAULT_STALE_AFTER_MINS: int = 60

__all__ = [
    "CACHE_SCHEMA_VERSION",
    "DEFAULT_ACCOUNT_ID",
    "DEFAULT_ACCOUNT_LABEL",
    "DEFAULT_HOST",
    "DEFAULT_PORT",
    "DEFAULT_PROVIDER_INSTANCE_ID",
    "DEFAULT_STALE_AFTER_MINS",
    "HTTP_QUOTA_SCHEMA_VERSION",
    "MIN_CLI_VERSION",
]
