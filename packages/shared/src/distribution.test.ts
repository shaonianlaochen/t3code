// @effect-diagnostics nodeBuiltinImport:off -- Real paths and symlink resolution matter here.
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeFS from "node:fs";
import { expect, it } from "vite-plus/test";
import { appSchemes, brand, runtime, release, trustedUpdates } from "./distribution.ts";
import { independentHome, sharesLiveState, checkStateOwner } from "./distributionHome.ts";

it("keeps storage and protocol identities independent of display names", () => {
  expect(appSchemes).toEqual(["slwb", "slwb-dev", "slwb-preview"]);
  expect(runtime.id).toBe("io.github.shaonianlaochen.workbench");
  expect(runtime.id).not.toContain(brand.name.toLowerCase());
  expect(trustedUpdates).toBe(false);
  expect(release.repository).toBeNull();
  expect(new Set([runtime.port, runtime.setupPort, runtime.devPort, runtime.webDevPort]).size).toBe(
    4,
  );
});

it("rejects old profiles, aliases, unowned data, and foreign markers without changing them", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "distribution-"));
  try {
    for (const name of [".t3", "T3 Code (Dev)", "t3code-v2", ".T3"])
      expect(() => independentHome(NodePath.join(dir, name, "userdata"))).toThrow();
    const live = NodePath.join(dir, ".slwb");
    const dev = NodePath.join(dir, "worktree");
    NodeFS.mkdirSync(NodePath.join(live, "userdata"), { recursive: true });
    NodeFS.mkdirSync(dev);
    NodeFS.symlinkSync(NodePath.join(live, "userdata"), NodePath.join(dev, "userdata"), "junction");
    expect(sharesLiveState(NodePath.join(dev, "userdata"), live)).toBe(true);
    expect(sharesLiveState(NodePath.join(live, "dev"), live)).toBe(false);
    const old = NodePath.join(dir, ".t3");
    NodeFS.mkdirSync(old);
    const alias = NodePath.join(dir, "alias");
    NodeFS.symlinkSync(old, alias, "junction");
    expect(() => independentHome(NodePath.join(alias, "not-yet-created"))).toThrow();
    expect(NodeFS.readdirSync(old)).toEqual([]);
    for (const file of [
      "client-settings.json",
      "saved-environments.json",
      "settings.json",
      "desktop-settings.json",
    ]) {
      const unowned = NodePath.join(dir, file + "-dir");
      NodeFS.mkdirSync(unowned);
      NodeFS.writeFileSync(NodePath.join(unowned, file), "{}");
      expect(() => checkStateOwner(unowned, true)).toThrow(/adopt/);
      expect(NodeFS.readdirSync(unowned)).toEqual([file]);
    }
    const other = NodePath.join(dir, "other");
    NodeFS.mkdirSync(other);
    NodeFS.writeFileSync(NodePath.join(other, "statev2.sqlite"), "old");
    expect(() => checkStateOwner(other, true)).toThrow();
    expect(NodeFS.readdirSync(other)).toEqual(["statev2.sqlite"]);
    const fresh = NodePath.join(dir, "new");
    checkStateOwner(fresh, false);
    expect(NodeFS.existsSync(fresh)).toBe(false);
    checkStateOwner(fresh, true);
    NodeFS.writeFileSync(NodePath.join(fresh, "statev2.sqlite"), "new");
    checkStateOwner(fresh, true);
    const wal = NodePath.join(fresh, "statev2.sqlite-wal");
    NodeFS.linkSync(NodePath.join(other, "statev2.sqlite"), wal);
    expect(() => checkStateOwner(fresh, true)).toThrow(/shared/);
    NodeFS.unlinkSync(wal);
    NodeFS.writeFileSync(NodePath.join(fresh, ".distribution-id"), "other");
    expect(() => checkStateOwner(fresh, true)).toThrow();
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});
