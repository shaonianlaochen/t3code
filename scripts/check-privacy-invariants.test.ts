// @effect-diagnostics nodeBuiltinImport:off - Exercise the shell gate against disposable zipped artifacts.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import JSZip from "jszip";
import { describe, expect, it } from "vite-plus/test";

async function scan(file: JSZip | string) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "s2-android-gate-"));
  try {
    const artifact = NodePath.join(dir, "app.zip");
    NodeFS.writeFileSync(
      artifact,
      typeof file === "string"
        ? file
        : await file.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
    );
    return NodeChildProcess.spawnSync(
      "bash",
      [NodePath.join(import.meta.dirname, "check-privacy-invariants.sh"), artifact],
      { encoding: "utf8" },
    );
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("Android privacy gate", () => {
  const apk = () =>
    new JSZip()
      .file("AndroidManifest.xml", "app")
      .file("classes.dex", "expo/modules/notifications");
  it("accepts clean APK and app bundle layouts", async () => {
    for (const archive of [
      apk(),
      new JSZip()
        .file("base/manifest/AndroidManifest.xml", "app")
        .file("base/dex/classes.dex", "local"),
    ]) {
      const result = await scan(archive);
      expect(result.status, result.stderr).toBe(0);
    }
  });
  it.each([
    ["classes2.dex", "Lexpo/modules/observe/ObservabilityBackgroundWorker;"],
    ["assets/index.android.bundle", "https://o.expo.dev/"],
    ["classes.dex", "Expo-Fatal-Error"],
    ["assets/data", "eas-observe-dispatch"],
  ])("rejects an uploader marker in %s", async (path, marker) => {
    const result = await scan(apk().file(path, marker));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("dispatch markers");
  });
  it("rejects malformed or incomplete artifacts", async () => {
    for (const file of ["bad zip", new JSZip().file("AndroidManifest.xml", "app")]) {
      expect((await scan(file)).status).toBe(1);
    }
  });
});
