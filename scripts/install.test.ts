// @effect-diagnostics nodeBuiltinImport:off -- Execute local installers with a disposable HOME and a recording HTTP endpoint.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeHttp from "node:http";

import * as NodeUtil from "node:util";
import { expect, it } from "vite-plus/test";

it("refuses remote installers before any network request or change to an existing command", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "installer-"));
  const launcher = NodePath.join(dir, "lio");
  NodeFS.writeFileSync(launcher, "foreign");
  const requests: string[] = [];
  const server = NodeHttp.createServer((req, res) => {
    requests.push(req.url ?? "");
    res.writeHead(404).end();
  });
  try {
    await new Promise<void>((resolve, reject) =>
      server.once("error", reject).listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const base = `http://127.0.0.1:${address.port}`;
    await new Promise<void>((resolve, reject) =>
      NodeHttp.get(base + "/control", (response) => {
        response.once("end", resolve);
        response.resume();
      }).once("error", reject),
    );
    const win = HostProcess.Platform.defaultValue() === "win32";
    const script = NodePath.join(import.meta.dirname, win ? "install.ps1" : "install.sh");
    const exec = NodeUtil.promisify(NodeChildProcess.execFile);
    await expect(
      exec(win ? "powershell" : "sh", win ? ["-NoProfile", "-File", script] : [script], {
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          HOME: dir,
          USERPROFILE: dir,
          T3CODE_INSTALL_BIN_DIR: dir,
          T3CODE_RELEASE_BASE_URL: base,
          T3CODE_HOME: dir,
          T3CODE_VERSION: "1.2.3",
        },
      }),
    ).rejects.toThrow(/installation is disabled/);
    expect(requests).toEqual(["/control"]);
    expect(NodeFS.readdirSync(dir)).toEqual(["lio"]);
    expect(NodeFS.readFileSync(launcher, "utf8")).toEqual("foreign");
  } finally {
    server.close();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});
