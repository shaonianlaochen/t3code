# Connect to your own server

This distribution starts without a T3 Connect account. Previously linked environments and credentials stay on disk. A cloud-only environment needs a direct route before you can use it here. Switching builds does not unlink the account.

Start your trusted server with `t3 serve`. Run `t3 pair` on the host and use an address reachable from the client. For your own Tailscale network, use `t3 pair --tailscale`. Keep the pairing link private. Browser access and local MCP approval use the server you connected to.

The desktop SSH client can reconnect to a paired server listening on loopback with its runtime record in the default T3 home. Disconnecting leaves that server running. To launch or pair through SSH, provision a trusted standalone executable at `~/.local/bin/t3-independent` on the remote host and set `T3CODE_SSH_EXECUTABLE_SHA256` to its trusted SHA-256 digest before starting the desktop app. Use direct pairing if you do not have a verified executable. Automatic server installation and updates are unavailable.

## Optional requests

Provider version checks start off. Existing explicit choices still apply. The server uses the bundled model catalogue. Local usage history is available without fetching prices. Costs may be unknown without cached prices. Refreshing the usage history in the app, including pulling down on Android, requests the LiteLLM price list from GitHub when due. Opening the page uses local data. Refreshing subscription limits is a separate action that checks all configured sources that support it.

Use `t3 triage` from your trusted installation for diagnostics. This build skips the automatic source checkout and starts with local diagnostic instructions. Your selected agent still uses its configured provider.

Configure your own speech credentials before using cloud transcription. Mobile connection tracing needs both an explicit HTTPS destination and your permission. Android notifications use the live server connection. They require connectivity and a running client. Reconnecting can recover unread events. Delivery while the phone is asleep depends on Android background restrictions.
