# Product usage data and diagnostics

This fork keeps usage and cost statistics available locally. The server does not send product usage events, even when you enable relay diagnostics. Agent feedback, activity sharing, software updates, and exports to your own collector have separate network behavior.

## Relay connection diagnostics

With tracing enabled, T3 Connect can send connection timings, request paths, environment and thread IDs, and error types to the configured diagnostics service.

- The **server and desktop app** in this fork default to tracing off. To opt in, set `T3CODE_TELEMETRY_ENABLED=true` before starting the app. To keep tracing off, set `T3CODE_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1` and restart. `DO_NOT_TRACK=1` takes precedence. Disabling the OpenTelemetry SDK also disables relay tracing.
- The **web client** uses the connected server's tracing setting. Older servers that omit this setting can allow tracing. Use a matching server version to get the default described above.
- **Managed policy**: Administrators can set `"telemetry": false` in [managed policy](./managed-policy.md#other-capabilities) for servers and desktop apps.
- The **mobile app** keeps startup crash logs on the device. Install the updated native app to remove automatic crash reporting. A JavaScript update alone cannot remove the old background uploader. Where available, **Send connection traces** is off by default under **Settings → About T3 Code → Diagnostics**. After upgrading from an earlier version, turn tracing on again if you want to share connection diagnostics. If the app cannot save your choice, sending stops for the current session. Retry before restarting to save the change.

## Agent feedback

Optional tool for agents to report T3 Code bugs or missing capabilities. Configure in **Settings → Labs → Agent feedback**:

- **Off** (default): Feedback tools and `t3 feedback` are disabled.
- **When I ask**: Agents submit a report only when you ask, shown as an interactive approval card before anything leaves your machine.
- **Automatic**: Also sends minimal automated reports (problem kind + tool/command name only—no text or conversation) when an agent hits a T3 tool failure; enables `t3 feedback` CLI reporting (up to 10/hour).

Approval cards show exact payloads (expected/actual/workaround, turn outline with no text, and optional **Include the conversation** up to 16 KB). File paths, usernames, hostnames, git remotes, and secret-like strings are scrubbed before saving, and reports use one-off random IDs. Inspect local reports with `t3 feedback list [--json]`.

## Agent activity for mobile notifications

**Settings → Sharing & access → Publish agent activity** sends project/thread titles, model names, and turn status to the T3 Connect relay for [mobile notifications and live activities](./mobile-notifications.md). This is independent of telemetry—turn it off directly on the host if you don't want it.

## Export diagnostics to your own OpenTelemetry receiver

Open **Settings → Maintenance → Diagnostics** (per environment) and enter OTLP HTTP endpoints (e.g. `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to verify connectivity.

`T3CODE_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` env vars override saved settings (use `T3CODE_OTLP_HEADERS` / `T3CODE_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents for auth and protobuf). Endpoints from settings or forwarded by the desktop app do not inherit authentication headers from the environment. For a collector that needs auth headers, set its endpoint with `T3CODE_OTLP_*_URL` plus `T3CODE_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
