// @effect-diagnostics nodeBuiltinImport:off - Exercises the actual launcher in an isolated POSIX home.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import { expect, it, vi } from "vite-plus/test";
import { buildRemoteLaunchScript, buildRemoteT3RunnerScript } from "./tunnel.ts";
vi.mock("@t3tools/shared/connectBuild", () => ({ T3_CONNECT_INCLUDED: false }));

it("rejects archive discovery before consulting PATH, a cached version or a mirror", () => {
  const script = buildRemoteT3RunnerScript({
    archiveVersion: "1.2.3",
    releaseBaseUrl: "https://invalid.test",
  });
  expect(script).toContain("exit 1");
  expect(script).not.toMatch(/command -v t3|\.install-complete|curl |wget |invalid\.test/);
});

it("only executes the provisioned remote binary after its digest matches", () => {
  const script = buildRemoteT3RunnerScript({ executableSha256: "a".repeat(64) });
  expect(script).toContain('exe="$HOME/.local/bin/t3-independent"');
  expect(script).toContain("a".repeat(64));
  expect(script).toContain('exec "$exe" "$@"');
  expect(script).not.toContain("command -v t3");
  expect(buildRemoteT3RunnerScript({ executableSha256: "invalid" })).not.toContain('exec "$exe"');
});

it("reattaches without launching an old runtime or touching its ownership", () => {
  const script = buildRemoteLaunchScript({});
  expect(script).toContain("server-runtime.json");
  expect(script).not.toMatch(/run-t3|--version|mkdir|curl|wget|nohup/);
});

it.skipIf(!NodeFS.existsSync("/bin/sh"))(
  "only reattaches to live loopback records and verifies standalone executables",
  () => {
    const home = NodeFS.mkdtempSync(NodeOS.tmpdir() + "/t3-reuse-");
    try {
      const runtime = home + "/.t3/userdata";
      NodeFS.mkdirSync(runtime, { recursive: true });
      const run = (script: string) =>
        NodeChildProcess.spawnSync("/bin/sh", ["-s", "--", "verified"], {
          input: script,
          env: { HOME: home, PATH: "/bin:/usr/bin" },
          encoding: "utf8",
        });
      const attach = buildRemoteLaunchScript({});
      expect(attach).not.toMatch(/\bnode\b/);
      const record = (origin: string, pid = process.pid) =>
        NodeFS.writeFileSync(
          runtime + "/server-runtime.json",
          JSON.stringify({ version: 1, pid, port: 4888, origin, serviceManaged: true }),
        );
      record("http://127.0.0.1:4888");
      expect(JSON.parse(run(attach).stdout)).toEqual({ remotePort: 4888, serverKind: "external" });
      for (const origin of ["http://other:4888", "http://127.0.0.1:4889"]) {
        record(origin);
        expect(run(attach).status).not.toBe(0);
      }
      record("http://127.0.0.1:4888", 0);
      expect(run(attach).status).not.toBe(0);
      const exe = home + "/.local/bin/t3-independent";
      NodeFS.mkdirSync(home + "/.local/bin", { recursive: true });
      const digest = () =>
        NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(exe)).digest("hex");
      const execute = (executableSha256: string) =>
        run(buildRemoteT3RunnerScript({ executableSha256 }));
      NodeFS.writeFileSync(exe, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
      expect(execute(digest()).status).not.toBe(0);
      NodeFS.copyFileSync("/bin/echo", exe);
      expect(execute("0".repeat(64)).status).not.toBe(0);
      expect(execute(digest()).stdout.trim()).toBe("verified");
    } finally {
      NodeFS.rmSync(home, { recursive: true, force: true });
    }
  },
);
