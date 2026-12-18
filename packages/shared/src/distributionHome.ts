// @effect-diagnostics nodeBuiltinImport:off -- Electron selects its profile before the Effect filesystem is available.
import { runtime } from "./distribution.ts";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

function checkPath(path: string) {
  if (
    /(?:^|[\\/])(?:\.t3|t3code-v2|t3code-dev|T3 Code \((?:Alpha|Dev)\))[ .]*(?:[\\/]|$)/i.test(path)
  ) {
    throw new Error("Refusing to share the upstream application's data directory.");
  }
}

/** Check the nearest existing ancestor too, before recursive mkdir follows a link. */
export function independentHome(path: string): string {
  checkPath(path);
  let current = NodePath.resolve(path);
  checkPath(current);
  for (;;) {
    try {
      checkPath(NodeFS.realpathSync.native(current));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = NodePath.dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
  return path;
}

export function checkPrivateFiles(...files: string[]) {
  for (const file of files) {
    const info = NodeFS.lstatSync(independentHome(file), { throwIfNoEntry: false });
    if (info && (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1))
      throw new Error("Refusing a shared state file.");
  }
}

export function checkDatabaseFiles(database: string) {
  checkPrivateFiles(...["", "-wal", "-shm", "-journal"].map((suffix) => database + suffix));
}

/** A worktree can alias the live profile through either its parent or userdata. */
export function sharesLiveState(directory: string, sharedHome: string) {
  const live = NodePath.join(sharedHome, "userdata");
  const same = (a: string, b: string) => {
    const first = NodeFS.statSync(a, { throwIfNoEntry: false, bigint: true });
    const second = NodeFS.statSync(b, { throwIfNoEntry: false, bigint: true });
    return (
      first !== undefined &&
      second !== undefined &&
      first.dev === second.dev &&
      first.ino === second.ino
    );
  };
  return (
    same(directory, live) ||
    (NodePath.basename(directory) === "userdata" &&
      same(NodePath.dirname(directory), sharedHome)) ||
    same(NodePath.join(directory, "statev2.sqlite"), NodePath.join(live, "statev2.sqlite"))
  );
}

/** A copied or renamed database is still an existing install. Never adopt it on first run. */
export function checkStateOwner(directory: string, claim: boolean) {
  const marker = NodePath.join(independentHome(directory), ".distribution-id");
  checkDatabaseFiles(NodePath.join(directory, "statev2.sqlite"));
  checkDatabaseFiles(NodePath.join(directory, "server-owner.sqlite"));
  checkPrivateFiles(
    marker,
    ...[
      "settings.json",
      "desktop-settings.json",
      "client-settings.json",
      "saved-environments.json",
      "ssh-launcher-id",
      "server-runtime.json",
      "dev-runner.sqlite",
      "dev-runner-owner.txt",
    ].map((name) => NodePath.join(directory, name)),
  );
  for (const name of ["logs", "secrets", "attachments", "themes", "triage"])
    independentHome(NodePath.join(directory, name));
  const read = () => {
    if (
      NodeFS.lstatSync(marker).isSymbolicLink() ||
      NodeFS.readFileSync(marker, "utf8") !== runtime.id
    )
      throw new Error("Data directory belongs to another distribution.");
  };
  try {
    return read();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  for (const name of [
    "settings.json",
    "client-settings.json",
    "desktop-settings.json",
    "saved-environments.json",
    "statev2.sqlite",
    "state.sqlite",
    "statev2.sqlite-wal",
    "server-owner.sqlite",
    "server-runtime.lock",
    "secrets",
  ]) {
    if (NodeFS.lstatSync(NodePath.join(directory, name), { throwIfNoEntry: false }))
      throw new Error("Refusing to adopt an existing data directory. Choose a fresh home.");
  }
  if (!claim) return;
  NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    NodeFS.writeFileSync(marker, runtime.id, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    read();
  }
}
