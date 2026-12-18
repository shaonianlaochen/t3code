// @effect-diagnostics nodeBuiltinImport:off -- Exercise the actual command entry points.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

it.each(["build-npm-launcher.ts", "npm-launcher/t3.mjs"])(
  "rejects npm distribution via %s",
  (file) => {
    const result = NodeChildProcess.spawnSync(
      process.execPath,
      [NodePath.join(import.meta.dirname, file)],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("is disabled");
  },
);
