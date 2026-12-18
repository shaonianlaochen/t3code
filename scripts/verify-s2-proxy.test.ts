// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

import { shouldFailVerification, type DirectSocketAttempt } from "./verify-s2-proxy.ts";

const PRELOAD_PATH = NodeURL.fileURLToPath(
  new URL("./s2-socket-audit-preload.mjs", import.meta.url),
);

function runWithPreload(script: string) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-s2-socket-audit-"));
  const logFile = NodePath.join(dir, "direct-sockets.jsonl");
  const result = NodeChildProcess.spawnSync(
    process.execPath,
    ["--import", PRELOAD_PATH, "-e", script],
    {
      env: { ...process.env, S2_DIRECT_SOCKET_LOG: logFile },
      encoding: "utf8",
      timeout: 10_000,
    },
  );
  const attempts: DirectSocketAttempt[] = NodeFS.existsSync(logFile)
    ? NodeFS.readFileSync(logFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as DirectSocketAttempt)
    : [];
  NodeFS.rmSync(dir, { recursive: true, force: true });
  return { result, attempts };
}

describe("S2 direct socket audit preload", () => {
  it("blocks and records net.connect, net.createConnection, http.get, tls.connect, and 127.* domains", () => {
    const { result, attempts } = runWithPreload(`
      const net = require("node:net");
      const tls = require("node:tls");
      const http = require("node:http");
      const attempts = [
        () => net.connect({ host: "192.0.2.1", port: 80 }),
        () => net.createConnection({ host: "192.0.2.2", port: 80 }),
        () => http.get("http://192.0.2.3/"),
        () => tls.connect({ host: "192.0.2.4", port: 443 }),
        () => net.connect({ host: "127.evil.example", port: 80 }),
      ];
      let blocked = 0;
      for (const start of attempts) {
        const socket = start();
        socket.on("error", (error) => {
          if (String(error.message).startsWith("Blocked direct non-loopback socket")) {
            blocked += 1;
          }
          if (blocked === attempts.length) process.exit(0);
        });
      }
      setTimeout(() => process.exit(1), 5000);
    `);

    expect(result.status, result.stderr).toBe(0);
    expect(attempts.map((attempt) => attempt.host).toSorted()).toEqual([
      "127.evil.example",
      "192.0.2.1",
      "192.0.2.2",
      "192.0.2.3",
      "192.0.2.4",
    ]);
  });

  it("allows real loopback connections without recording them", () => {
    const { result, attempts } = runWithPreload(`
      const net = require("node:net");
      const server = net.createServer((socket) => socket.end());
      server.listen(0, "127.0.0.1", () => {
        const port = server.address().port;
        const socket = net.connect({ host: "127.0.0.1", port });
        socket.on("connect", () => {
          socket.end();
          server.close(() => process.exit(0));
        });
        socket.on("error", () => process.exit(1));
      });
      setTimeout(() => process.exit(1), 5000);
    `);

    expect(result.status, result.stderr).toBe(0);
    expect(attempts).toEqual([]);
  });

  it("fails verification on errors, forbidden requests, or any direct socket attempt", () => {
    const clean = {
      observationComplete: true,
      error: null,
      forbiddenHits: [],
      directNonLoopbackSocketAttempts: [],
    };
    expect(shouldFailVerification(clean)).toBe(false);
    expect(shouldFailVerification({ ...clean, error: "startup failed" })).toBe(true);
    expect(shouldFailVerification({ ...clean, forbiddenHits: [{}] })).toBe(true);
    expect(shouldFailVerification({ ...clean, directNonLoopbackSocketAttempts: [{}] })).toBe(true);
  });
});

it("rejects an incomplete observation even after the server became ready", () => {
  const clean = { error: null, forbiddenHits: [], directNonLoopbackSocketAttempts: [] };
  const report = { ...clean, observationComplete: false };
  expect(shouldFailVerification(report)).toBe(true);
});
