// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalFetch:off globalTimers:off globalConsole:off - Audit-only host verification script.
// Audit-only isolated server startup check; it fails on direct non-loopback sockets or forbidden destinations.
// This is not a production network isolation mechanism.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export interface RecordedRequest {
  readonly kind: string;
  readonly method: string;
  readonly url: string;
  readonly host: string;
}

export interface DirectSocketAttempt {
  readonly host: string;
  readonly port?: unknown;
}

export interface VerificationReport {
  readonly scope: string;
  readonly serverReady: boolean;
  readonly observationComplete: boolean;
  readonly proxyPort: number;
  readonly totalOutboundThroughProxy: number;
  readonly recordedRequests: ReadonlyArray<RecordedRequest>;
  readonly directNonLoopbackSocketAttempts: ReadonlyArray<DirectSocketAttempt>;
  readonly forbiddenHits: ReadonlyArray<RecordedRequest>;
  readonly error: string | null;
}

export const shouldFailVerification = (report: {
  readonly observationComplete: boolean;
  readonly error: string | null;
  readonly forbiddenHits: ReadonlyArray<unknown>;
  readonly directNonLoopbackSocketAttempts: ReadonlyArray<unknown>;
}) =>
  !report.observationComplete ||
  report.error !== null ||
  report.forbiddenHits.length > 0 ||
  report.directNonLoopbackSocketAttempts.length > 0;

const PRELOAD_PATH = NodeURL.fileURLToPath(
  new URL("./s2-socket-audit-preload.mjs", import.meta.url),
);
const REPO_ROOT = NodeURL.fileURLToPath(new URL("..", import.meta.url));

const FORBIDDEN_PATTERNS = [
  /t3\.codes|expo\.dev|registry\.npmjs\.org|github(?:usercontent)?\.com/i,
  /posthog/i,
  /axiom/i,
  /sentry/i,
  /telemetry/i,
  /clerk/i,
  /anthropic\.com\/api\/oauth\/usage/i,
];

async function main() {
  const worktree = process.argv[2] ?? REPO_ROOT;
  const recordedRequests: RecordedRequest[] = [];

  const proxy = NodeHttp.createServer((req, res) => {
    recordedRequests.push({
      kind: "http",
      method: req.method ?? "",
      url: req.url ?? "",
      host: req.headers.host ?? "",
    });
    res.writeHead(403, { "content-type": "text/plain" });
    res.end("blocked by S2 isolation proxy");
  });
  proxy.on("connect", (req, clientSocket) => {
    recordedRequests.push({
      kind: "https-connect",
      method: "CONNECT",
      url: req.url ?? "",
      host: req.url ?? req.headers.host ?? "",
    });
    clientSocket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    clientSocket.destroy();
  });

  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const address = proxy.address();
  if (address === null || typeof address === "string") {
    throw new Error("proxy did not bind to a TCP port");
  }
  const proxyPort = address.port;
  const proxyUrl = `http://127.0.0.1:${proxyPort}`;

  const tmpRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-s2-proxy-test-"));
  const fakeHome = NodePath.join(tmpRoot, "home");
  const fakeT3Home = NodePath.join(tmpRoot, "t3home");
  NodeFS.mkdirSync(NodePath.join(fakeHome, ".codex"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(fakeHome, ".claude"), { recursive: true });
  NodeFS.mkdirSync(fakeT3Home, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(fakeHome, ".codex", "auth.json"),
    JSON.stringify({ tokens: { access_token: "mock-codex-token", account_id: "mock-acct-1" } }),
    { mode: 0o600 },
  );
  NodeFS.writeFileSync(
    NodePath.join(fakeHome, ".claude", ".credentials.json"),
    JSON.stringify({ claudeAiOauth: { accessToken: "mock-claude-token" } }),
    { mode: 0o600 },
  );

  const portProbe = NodeHttp.createServer();
  await new Promise<void>((resolve) => portProbe.listen(0, "127.0.0.1", resolve));
  const probeAddress = portProbe.address();
  if (probeAddress === null || typeof probeAddress === "string") {
    throw new Error("port probe did not bind to a TCP port");
  }
  const serverPort = probeAddress.port;
  await new Promise<void>((resolve) => portProbe.close(() => resolve()));

  const directSocketLog = NodePath.join(tmpRoot, "direct-sockets.jsonl");
  const cleanEnv = {
    PATH: process.env.PATH,
    HOME: fakeHome,
    USER: "t3",
    LANG: "C.UTF-8",
    T3CODE_HOME: fakeT3Home,
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    ALL_PROXY: proxyUrl,
    NO_PROXY: "127.0.0.1,localhost",
    NODE_USE_ENV_PROXY: "1",
    S2_DIRECT_SOCKET_LOG: directSocketLog,
    NODE_OPTIONS: `--import=${PRELOAD_PATH}`,
  };

  const logs: string[] = [];
  const child = NodeChildProcess.spawn(
    process.execPath,
    [
      NodePath.join(worktree, "apps/server/src/bin.ts"),
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(serverPort),
      "--no-browser",
    ],
    { cwd: worktree, env: cleanEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout.on("data", (data: Buffer) => logs.push(data.toString()));
  child.stderr.on("data", (data: Buffer) => logs.push(data.toString()));

  const waitForServer = async (timeoutMs = 20_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`Server exited early (${child.exitCode}):\n${logs.join("")}`);
      }
      if (logs.join("").includes("T3 Code server is ready.")) {
        const res = await fetch(`http://127.0.0.1:${serverPort}/`);
        return { status: res.status };
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`Server did not become ready within ${timeoutMs}ms:\n${logs.join("")}`);
  };

  let serverReady = false;
  let observationComplete = false;
  let exitError: unknown = null;
  let directSocketAttempts: DirectSocketAttempt[] = [];
  try {
    await waitForServer();
    serverReady = true;
    // Let startup background tasks and analytics ticks settle.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  } catch (error) {
    exitError = error;
  } finally {
    observationComplete =
      serverReady && exitError === null && child.exitCode === null && child.signalCode === null;
    if (!observationComplete && exitError === null)
      exitError = new Error("Server exited during observation.");
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 5_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    proxy.close();
    if (NodeFS.existsSync(directSocketLog)) {
      directSocketAttempts = NodeFS.readFileSync(directSocketLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as DirectSocketAttempt);
    }
    NodeFS.rmSync(tmpRoot, { recursive: true, force: true });
  }

  const forbiddenHits = recordedRequests.filter((request) =>
    FORBIDDEN_PATTERNS.some((pattern) => pattern.test(`${request.host} ${request.url}`)),
  );

  const report: VerificationReport = {
    scope:
      "server-process startup (HTTP_PROXY/HTTPS_PROXY + Node net.Socket direct-connect hook; audit only, not production isolation)",
    serverReady,
    observationComplete,
    proxyPort,
    totalOutboundThroughProxy: recordedRequests.length,
    recordedRequests,
    directNonLoopbackSocketAttempts: directSocketAttempts,
    forbiddenHits,
    error: exitError === null ? null : String(exitError),
  };

  console.log(JSON.stringify(report, null, 2));
  if (shouldFailVerification(report)) process.exit(1);
}

const invokedPath = process.argv[1];
if (
  invokedPath !== undefined &&
  NodePath.resolve(invokedPath) === NodeURL.fileURLToPath(import.meta.url)
) {
  await main();
}
