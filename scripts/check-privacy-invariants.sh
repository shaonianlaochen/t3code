#!/usr/bin/env bash
# S2 Privacy & Security Invariant Gate (inspired by M3 Code's check-fork-invariants.sh).
# Verifies that disabled telemetry, opt-in diagnostics, owner-hash omission,
# and S2 security boundaries have not regressed.
set -euo pipefail
cd "$(cd "$(dirname "$0")/.." && pwd)"

bad=0
fail() {
  echo "FAIL: $1" >&2
  bad=1
}

# 1. Server must wire AnalyticsService.layerNoop (never the live outbound layer by default).
if ! grep -q "Layer.provideMerge(AnalyticsService.layerNoop)" apps/server/src/server.ts; then
  fail "apps/server/src/server.ts must provide AnalyticsService.layerNoop"
fi

# 2. AnalyticsService must not embed hardcoded ingest.t3.codes or PostHog project keys.
if grep -qE "ingest\.t3\.codes|phc_[A-Za-z0-9]+" apps/server/src/telemetry/AnalyticsService.ts; then
  fail "apps/server/src/telemetry/AnalyticsService.ts contains hardcoded ingest host or PostHog key"
fi

# 3. Relay tracing must be opt-in (telemetry.value === true), never opt-out.
if ! grep -q "telemetry.value === true" packages/shared/src/otelEnvironment.ts; then
  fail "packages/shared/src/otelEnvironment.ts: isRelayTracingEnabled must require explicit opt-in"
fi

# 4. Connecting clients must not append clientOwner / clientDevice tracking hashes by default.
if grep -q "hashTelemetryId" packages/client-runtime/src/authorization/remote.ts; then
  fail "packages/client-runtime/src/authorization/remote.ts must not hash account/device IDs onto WS URLs"
fi

# 5. Web relay telemetry must default off unless explicitly enabled.
if grep -q "isHostedStaticApp() ? true" apps/web/src/cloud/publicConfig.ts; then
  fail "apps/web/src/cloud/publicConfig.ts must not enable relay telemetry by default"
fi

# 6. No Observe SDK, legacy worker, or crash ingest endpoint in the mobile client.
observe='expo-observe|expo-app-metrics|expo[./]modules[./](observe|appmetrics)|ObservabilityBackgroundWorker|eas-observe-dispatch|/v1/mobile/observe|observe\.invalid|o\.expo\.dev|Expo-Fatal-Error'
if git grep --untracked -lE "$observe" -- apps/mobile pnpm-lock.yaml; then
  fail "Mobile crash uploader or native dependency reintroduced"
else
  [[ $? == 1 ]] || fail "Mobile source scan failed"
fi
if ! node -e 'const pkg = require("./apps/mobile/package.json"); process.exit(pkg.expo.autolinking.buildFromSource.includes("expo-updates") ? 0 : 1)'; then
  fail "Build expo-updates from source to include the OTA privacy patch"
fi
for loader in android/src/main/java/expo/modules/updates/loader/FileDownloader.kt ios/EXUpdates/AppLoader/FileDownloader.swift; do
  path="apps/mobile/node_modules/expo-updates/$loader"
  if [[ ! -s "$path" ]] || ! grep -q "Expo-Runtime-Version" "$path" || grep -qi "Expo-Fatal-Error" "$path"; then
    fail "Check the installed OTA privacy patch in $path"
  fi
done

# Optional built APK or AAB. Check every DEX and bundled asset, without extracting untrusted paths.
if (( $# )); then
  apk=$1
  unzip -tq "$apk" >/dev/null || { echo "Invalid Android archive" >&2; exit 1; }
  entries=$(unzip -Z1 "$apk")
  if grep -qx 'base/manifest/AndroidManifest\.xml' <<<"$entries"; then
    grep -qx 'base/dex/classes\.dex' <<<"$entries" || fail "Missing base DEX"
  else
    grep -qx 'AndroidManifest\.xml' <<<"$entries" || fail "Missing AndroidManifest.xml"
    grep -qx 'classes\.dex' <<<"$entries" || fail "Missing classes.dex"
  fi
  if unzip -p "$apk" | LC_ALL=C grep -aE "$observe" >/dev/null; then
    fail "Observe or legacy dispatch markers found in Android archive"
  else
    status=("${PIPESTATUS[@]}")
    [[ ${status[0]} == 0 && ${status[1]} == 1 ]] || fail "Android archive scan failed"
  fi
fi

# 7. HTTP quota sources must not send credentials over non-loopback HTTP on GET or POST /refresh.
if ! grep -q "managementKey.length > 0 && url.protocol !== \"https:\" && !isLoopbackHost(url.hostname)" apps/server/src/usage/UsageLimitSources.ts; then
  fail "apps/server/src/usage/UsageLimitSources.ts must reject non-loopback HTTP GET with managementKey"
fi
if ! grep -q "url.protocol !== \"https:\" && !isLoopbackHost(url.hostname)" apps/server/src/usage/UsageLimitSources.ts; then
  fail "apps/server/src/usage/UsageLimitSources.ts must reject non-loopback HTTP on /refresh"
fi
if ! grep -q "if (managementKey.length === 0) return;" apps/server/src/usage/UsageLimitSources.ts; then
  fail "apps/server/src/usage/UsageLimitSources.ts must reject empty managementKey on /refresh"
fi

# 8. Unofficial CLIProxyAPI adapters must use an explicit opt-in allowlist (fail-closed).
if grep -q "T3CODE_CLIPROXY_DISABLED_PROVIDERS" apps/server/src/usage/cliproxyApi.ts; then
  fail "apps/server/src/usage/cliproxyApi.ts must not use fail-open T3CODE_CLIPROXY_DISABLED_PROVIDERS"
fi
if ! grep -q "T3CODE_CLIPROXY_ALLOWED_PROVIDERS" apps/server/src/usage/cliproxyApi.ts; then
  fail "apps/server/src/usage/cliproxyApi.ts must require explicit T3CODE_CLIPROXY_ALLOWED_PROVIDERS opt-in"
fi
if ! grep -q "Non-loopback HTTP hub management requires HTTPS." apps/server/src/usage/cliproxyApi.ts; then
  fail "apps/server/src/usage/cliproxyApi.ts management API must reject non-loopback plain HTTP"
fi
if ! grep -q 'Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" })' apps/server/src/usage/cliproxyApi.ts; then
  fail "apps/server/src/usage/cliproxyApi.ts management API must reject redirects"
fi

# 9. ClaudeDriver.consumeResetCredit must re-verify live usageAccess before redemption.
if ! grep -q "if (!(yield\* usageAccess)) return \"noCredit\"" apps/server/src/provider/Drivers/ClaudeDriver.ts; then
  fail "apps/server/src/provider/Drivers/ClaudeDriver.ts must re-verify usageAccess before redeeming"
fi

if [ "$bad" -ne 0 ]; then
  echo "Privacy invariant gate FAILED." >&2
  exit 1
fi

echo "PASS: S2 static privacy checks"
if (( $# )); then echo "PASS: Android archive scan"; fi
