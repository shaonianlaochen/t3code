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
