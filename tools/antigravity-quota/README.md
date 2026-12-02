# Antigravity Quota Cache & Read-Only T3 HTTP Source

Small Python 3 standard-library utility that manually refreshes Antigravity subscription quota through the official `agy` CLI and serves the cached snapshot over a localhost read-only HTTP endpoint conforming to **T3 Code HTTP quota source version 1**.

## Architecture & Guardrails

- **Strict command separation**:
  - `refresh` is a **manual** command. It checks `agy --version >= 1.1.11`, then runs `agy -p /usage --output-format json` once with closed stdin, sanitized environment, bounded output, and hard timeouts.
  - `serve` is a **read-only** HTTP server bound to `127.0.0.1` by default. `http_server.py` never imports `subprocess` or `refresh` and **never invokes `agy`** — even when T3 Code polls `GET /quota` periodically.
  - `show` prints the current cached T3 v1 JSON payload to stdout without invoking `agy`.
- **No scheduled live queries**: Per Google's guidance in [`google-antigravity/antigravity-cli#2053`](https://github.com/google-antigravity/antigravity-cli/issues/2053), each `agy -p /usage` invocation triggers a live backend quota refresh and there is no published safe background polling interval. Only manual refreshes invoke `agy`.
- **No credential/token access or internal APIs**: Never reads or copies `antigravity-oauth-token`, never accesses OS keyrings, never calls Google private/internal endpoints or the local language server, and never sends prompts to a model.
- **Safety checks on `refresh`**:
  - Rejects `agy < 1.1.11` before `/usage` is ever executed (earlier versions executed `/usage` in print mode as a billed prompt).
  - Rejects model turns (`num_turns > 0`, non-empty `conversation_id`, positive token usage, or unexpected text `response` without a `/usage` payload).
  - Streams `stderr` and aborts the child process immediately if `agy` emits an interactive sign-in prompt (`Authentication required. Please visit the URL`), and rejects signed-out / `AGY_ERROR` 401 responses.
  - Strictly validates percentages (`remaining_fraction` / `used_fraction` in `[0, 1]`, `*_percent` / `*_percentage` in `[0, 100]`, finite, non-boolean) and rejects malformed, conflicting, duplicate, or empty quotas instead of guessing values.
  - Retains valid ISO-8601 UTC reset timestamps while omitting epoch-zero / pre-2000 sentinel timestamps (`1970-01-01T00:00:00Z`), rolling full-window untouched sentinels, and unparseable/naive timestamps.
  - Atomically persists only normalized non-secret quota data (`0600`, `fsync` + `os.replace`) and preserves the last good snapshot if a subsequent refresh fails.

## Usage

Run from this directory (or with `PYTHONPATH` pointing here):

### 1. Manual refresh

```bash
./antigravity-quota refresh --cache /path/to/snapshot.json
```

Useful flags:

- `--agy-bin <path>` (or `ANTIGRAVITY_QUOTA_AGY_BIN`, default `agy`)
- `--timeout <seconds>` (default `25`)
- `--version-timeout <seconds>` (default `5`)
- `--home <dir>` / `--gemini-home <dir>` (optional explicit profile dirs; see Profile & Account Considerations below)
- `--json` (print refreshed cache JSON to stdout)

### 2. Inspect cached T3 v1 payload

```bash
./antigravity-quota show \
  --cache /path/to/snapshot.json \
  --provider-instance-id antigravity
```

### 3. Run the read-only HTTP server

```bash
./antigravity-quota serve \
  --cache /path/to/snapshot.json \
  --host 127.0.0.1 \
  --port 8787 \
  --provider-instance-id antigravity \
  --stale-after-mins 60
```

Routes (read-only `GET` and `HEAD`; write methods return `405 Method Not Allowed`):

- `GET /quota`, `GET /v1/quota`, `GET /`: returns T3 HTTP quota source version 1 JSON (`200 OK`), or `503 Service Unavailable` before the first valid snapshot (or if the cache file is corrupt).
- `GET /healthz`: returns lightweight non-secret cache freshness and last-attempt metadata (`200 OK`).

Optional Bearer authentication: pass `--bearer-token-file <path>` or set `ANTIGRAVITY_QUOTA_BEARER_TOKEN` (verified with constant-time comparison).

## T3 HTTP Quota Source v1 Output & Freshness Labeling

Example response from `GET /quota`:

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "antigravity-local",
      "label": "Antigravity · refreshed 2026-01-15 10:30 UTC (5m ago)",
      "providerInstanceId": "antigravity",
      "windows": [
        {
          "id": "gemini-5h",
          "kind": "session",
          "label": "Gemini · 5-hour",
          "usedPercent": 35.0,
          "resetsAt": "2026-01-15T15:00:00Z"
        },
        {
          "id": "gemini-weekly",
          "kind": "weekly",
          "label": "Gemini · Weekly",
          "usedPercent": 20.0,
          "resetsAt": "2026-01-22T09:00:00Z"
        },
        {
          "id": "3p-5h",
          "kind": "session",
          "label": "Claude & GPT (shared) · 5-hour",
          "usedPercent": 0.0
        },
        {
          "id": "3p-weekly",
          "kind": "weekly",
          "label": "Claude & GPT (shared) · Weekly",
          "usedPercent": 0.0
        }
      ]
    }
  ]
}
```

Freshness is computed dynamically on each `GET` against `refreshedAt` and surfaced in both `accounts[0].label` and response headers (`X-Quota-Refreshed-At`, `X-Quota-Age-Seconds`, `X-Quota-Freshness`, and `X-Quota-Last-Refresh-Failed: true` when a newer manual refresh failed while the last good snapshot was preserved):

- Fresh: `Antigravity · refreshed 2026-01-15 10:30 UTC (5m ago)`
- Stale (`age > --stale-after-mins`): `Antigravity · stale (2h ago, refreshed 2026-01-15 10:30 UTC)`
- Last refresh failed (last good preserved): `Antigravity · cached 15m ago (last refresh failed)` or `Antigravity · stale (2h ago, last refresh failed)`

`providerInstanceId` is validated against T3's `ProviderInstanceId` slug rule (`^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`) so T3 binds the quota windows to the matching Antigravity instance card without rejecting the payload.

## Profile & Account Considerations

1. **Which account `agy -p /usage` queries**: As documented in [`pingdotgg/t3code#43788`](https://github.com/pingdotgg/t3code/pull/43788), `agy -p /usage` resolves its CLI credentials from `$HOME/.gemini/antigravity-cli/` (or the host keyring) and may ignore `GEMINI_HOME` when `HOME` points to the default user home. It does **not** automatically pick up T3's isolated ACP profile directory.
   - Sign in the intended consumer/business OAuth account with the official CLI (`agy login`) under the user/profile where you run manual `refresh`, or pass `--home <existing-signed-in-home>` if you maintain separate OS home directories per profile.
   - This utility intentionally refuses to read or copy `antigravity-oauth-token` files across directories.
2. **Non-OAuth accounts**: API-key (`GEMINI_API_KEY`) and Vertex/ADC auth modes have no Antigravity subscription quota. `refresh` strips `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_APPLICATION_CREDENTIALS`, `ANTIGRAVITY_*`, `AGY_*`, `SSH_*`, and sets `BROWSER=none` and `AGY_CLI_DISABLE_AUTO_UPDATE=true` before spawning `agy`.
3. **Avoid running manual refresh during an active `agy` turn**: Issue [`google-antigravity/antigravity-cli#1884`](https://github.com/google-antigravity/antigravity-cli/issues/1884) (referenced in `#2053`) notes that starting `agy` on certain CLI versions (`>= 1.5.17`) while another `agy` process is actively running a conversation can trigger startup recovery on the live session. Run `antigravity-quota refresh` manually when no live `agy` turn is in progress.
4. **Wiring into T3 Code**:
   - **Step 1 — Sign in the standalone `agy` CLI with the matching Google account**:
     Run `agy login` under the OS user/home that will run manual `refresh`, and authenticate with the **same Google account** used by T3 Code's Antigravity provider. If you keep isolated homes per profile, pass `--home /path/to/profile-home` to `refresh`.
   - **Step 2 — Run one manual refresh to create the cache snapshot**:
     ```bash
     ./antigravity-quota refresh --cache /path/to/antigravity-quota-snapshot.json
     ```
     _(Make sure no live `agy` turn is running when you trigger a manual refresh.)_
   - **Step 3 — Start the read-only localhost HTTP server**:
     ```bash
     ./antigravity-quota serve \
       --cache /path/to/antigravity-quota-snapshot.json \
       --host 127.0.0.1 \
       --port 8787 \
       --provider-instance-id antigravity \
       --stale-after-mins 60
     ```
     Verify `curl -s http://127.0.0.1:8787/quota` returns `version: 1` JSON with `providerInstanceId: "antigravity"`.
   - **Step 4 — Add the HTTP quota source in T3 Code**:
     Open **Settings → Providers → Usage providers → Add HTTP source**, enter `http://127.0.0.1:8787/quota` (and the optional Bearer token if you enabled one). Once saved, both **Usage → Limits** and the thread details dual-quota card will display the Antigravity windows alongside Codex, including stale / last-refresh-failed indicators.

## Running Tests

All tests use representative redacted fixtures and temporary mock CLI scripts (never invoking live `agy`):

```bash
python3 -m unittest discover -s tests -v
```
