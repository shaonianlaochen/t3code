// @effect-diagnostics nodeBuiltinImport:off -- Inspect temporary build artifacts.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { expect, it } from "vite-plus/test";
import { checkDistribution, checkWebArtifact, inspectArtifact } from "./check-distribution.ts";

it("keeps the local channel offline and refuses mixed Web artifacts", () => {
  checkDistribution();
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "distribution-"));
  try {
    const write = (name: string, body: string) =>
      NodeFS.writeFileSync(NodePath.join(dir, name), body);
    for (const name of ["LICENSE", "TRADEMARK.md"])
      write(name, NodeFS.readFileSync(NodePath.join(import.meta.dirname, "..", name), "utf8"));
    write("index.html", "<title>Lio</title>");
    write("manifest.webmanifest", JSON.stringify({ id: "/slwb", name: "Lio", icons: [] }));
    checkWebArtifact(dir);
    write("favicon.ico", "abc");
    expect(() => checkWebArtifact(dir)).toThrow(/Unexpected/);
    const file = NodePath.join(dir, "favicon.ico");
    const sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    expect(inspectArtifact(file, sha).size).toBe(3);
    write("favicon.ico", "xyz");
    expect(() => inspectArtifact(file, sha)).toThrow(/mismatch/);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("keeps the private assistant out of Lio startup and distribution", () => {
  const read = (path: string) =>
    NodeFS.readFileSync(NodePath.join(import.meta.dirname, "..", path), "utf8");
  const harness = JSON.parse(read("apps/personal-assistant-harness/package.json"));
  expect(harness.private).toBe(true);
  expect(JSON.parse(read("package.json")).scripts.start).toBe("vp run --filter t3 start");
  for (const path of [
    "apps/server/package.json",
    "apps/web/package.json",
    "apps/desktop/package.json",
    "apps/mobile/package.json",
    "scripts/dev-runner.ts",
    "scripts/build-cli-archive.ts",
    "scripts/build-desktop-artifact.ts",
    "distribution/Dockerfile",
    "distribution/compose.yaml",
  ]) {
    const input = read(path);
    expect(input, path).not.toContain(harness.name);
    expect(input, path).not.toMatch(/assistant-harness|personal-assistant-harness/);
  }
});
