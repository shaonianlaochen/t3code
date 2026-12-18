#!/usr/bin/env node

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { checkStateOwner, independentHome } from "@t3tools/shared/distributionHome";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Digest from "effect/crypto/Digest";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { fileDigest } from "../src/assets/AttachmentUpload.ts";

import { freeBytes } from "../src/persistence/DatabaseMaintenance.ts";
import { buildHistory, HistoryImportError, reject } from "./historySnapshot.ts";

const isHistoryImportError = Schema.is(HistoryImportError);

type Request = {
  readonly mode: "preview" | "import" | "rollback";
  readonly target: string;
  readonly source?: string | undefined;
  readonly receipt?: string | undefined;
};

const fingerprint = Effect.fn("History.fingerprint")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.lstat(file);
  if (info.type !== "File" || Option.getOrUndefined(info.nlink) !== 1n)
    return yield* reject("unsafe file");
  return { bytes: Number(info.size), sha256: yield* fileDigest(file) };
});

const digest = (value: unknown) =>
  Digest.Digest.pipe(
    Effect.flatMap((service) =>
      service.digestHex(Digest.sha256, new TextEncoder().encode(JSON.stringify(value))),
    ),
  );

const directory = Effect.fn("History.directory")(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (
    (yield* fs.lstat(dir)).type !== "Directory" ||
    (yield* fs.realPath(dir)) !== path.resolve(dir)
  )
    return yield* reject("directory alias");
});

const batch = Effect.fn("History.batch")(function* (source: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* directory(source);
  const names = yield* fs.readDirectory(source);
  if (
    !names.includes("statev2.sqlite") ||
    names.some((n) => !["statev2.sqlite", "statev2.sqlite-wal", "attachments"].includes(n))
  )
    return yield* reject("expected a detached V2 snapshot without runtime files or shared memory");
  const files = ["statev2.sqlite"];
  if (names.includes("statev2.sqlite-wal")) files.push("statev2.sqlite-wal");
  const folder = path.join(source, "attachments");
  if (names.includes("attachments")) {
    yield* directory(folder);
    for (const name of (yield* fs.readDirectory(folder)).sort())
      files.push(path.join("attachments", name));
  }
  const entries = yield* Effect.forEach(
    files,
    Effect.fnUntraced(function* (file) {
      return { file, ...(yield* fingerprint(path.join(source, file))) };
    }),
  );
  return { entries, id: yield* digest(["history-v2", entries]) };
});

const outputDigest = Effect.fn("History.outputDigest")(function* (target: string, id: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = [];
  for (const folder of ["", "userdata", "history", "history/attachments"]) {
    const dir = path.join(target, folder);
    yield* directory(dir);
    for (const name of (yield* fs.readDirectory(dir)).sort()) {
      const rel = path.join(folder, name);
      if (
        ["userdata", "history", ".history-import", path.join("history", "attachments")].includes(
          rel,
        )
      )
        continue;
      files.push([rel, yield* fingerprint(path.join(dir, name))]);
    }
  }
  return yield* digest([id, files]);
});

const existing = Effect.fn("History.existing")(function* (target: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* directory(target);
  const seal = path.join(target, ".history-import");
  yield* fingerprint(seal);
  const text = yield* fs.readFileString(seal);
  if (!/^[0-9a-f]{128}$/.test(text)) return yield* reject("receipt");
  const receipt = text.slice(0, 64);
  const state = path.join(target, "userdata");
  yield* directory(state);
  checkStateOwner(state, false);
  if (!(yield* fs.exists(path.join(state, ".distribution-id")))) return yield* reject("unowned");
  const output = yield* outputDigest(target, receipt);
  if (text !== receipt + output) return yield* reject("target changed");
  return { receipt, output };
});

const syncFile = (file: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* (yield* fs.open(file, { flag: "r+" })).sync;
    }),
  );

const run = Effect.fn("History.run")(function* (input: Request) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = independentHome(path.resolve(input.target));
  const parent = path.dirname(target);
  yield* directory(parent);
  if (!input.target.trim() || target === parent) return yield* reject("target required");
  const exists = yield* fs.exists(target);
  if (input.mode === "rollback") {
    const current = yield* existing(target);
    if (current.output !== input.receipt) return yield* reject("target changed");
    const saved = yield* fs.makeTempDirectory({ directory: parent, prefix: ".history-rollback-" });
    yield* fs.rename(target, path.join(saved, "preserved"));
    return { status: "rolled back", receipt: current.output, backup: path.basename(saved) };
  }
  if (!input.source?.trim()) return yield* reject("snapshot required");
  const source = independentHome(path.resolve(input.source));
  const relative = path.relative(source, target);
  if (
    !relative ||
    (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative)) ||
    path.relative(target, source).split(path.sep)[0] !== ".."
  )
    return yield* reject("overlapping roots");
  const { entries, id } = yield* batch(source);
  if (input.mode === "import" && id !== input.receipt) return yield* reject("snapshot changed");
  if (exists) {
    const current = yield* existing(target);
    if (current.receipt !== id) return yield* reject("different import");
    return { status: "already imported", receipt: current.output };
  }
  const bytes = entries.reduce((n, e) => n + e.bytes, 0);
  if ((yield* freeBytes(parent)) < 4 * bytes + 64 * 1024 * 1024) return yield* reject("space");
  const temporary = yield* fs.makeTempDirectoryScoped({
    directory: parent,
    prefix: ".history-stage-",
  });
  const root = path.join(temporary, "new");
  yield* fs.makeDirectory(root, { mode: 0o700 });
  const state = path.join(root, "userdata");
  const history = path.join(root, "history");
  const attachments = path.join(history, "attachments");
  yield* fs.makeDirectory(attachments, { recursive: true, mode: 0o700 });
  for (const entry of entries) {
    const copy = path.join(path.dirname(entry.file) === "." ? temporary : history, entry.file);
    yield* fs.copyFile(path.join(source, entry.file), copy);
    if ((yield* fingerprint(copy)).sha256 !== entry.sha256) return yield* reject("copy changed");
  }
  const db = path.join(history, "history.sqlite");
  const wal = entries.find((entry) => entry.file === "statev2.sqlite-wal");
  const archive = yield* buildHistory(path.join(temporary, "statev2.sqlite"), db, wal?.bytes);
  const attachmentFiles = entries.filter((e) => path.dirname(e.file) !== ".");
  if (
    archive.attachments.size !== attachmentFiles.length ||
    attachmentFiles.some((e) => archive.attachments.get(path.basename(e.file)) !== e.bytes)
  )
    return yield* reject("missing, extra or changed attachment");
  if (input.mode === "preview" && (yield* batch(source)).id !== id)
    return yield* reject("snapshot changed");
  const summary = { ...archive.summary, bytes, attachments: archive.attachments.size };
  if (input.mode === "preview") return { status: "preview", receipt: id, summary };
  checkStateOwner(state, true);
  const identity = yield* (yield* SecureRandom.SecureRandom).uuidV4();
  yield* fs.writeFileString(path.join(state, "environment-id"), identity + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  for (const file of [
    db,
    path.join(state, "environment-id"),
    path.join(state, ".distribution-id"),
    ...attachmentFiles.map((e) => path.join(history, e.file)),
  ]) {
    yield* syncFile(file);
    if (file === db || path.dirname(file) === attachments) yield* fs.chmod(file, 0o400);
  }
  const output = yield* outputDigest(root, id);
  yield* fs.writeFileString(path.join(root, ".history-import"), id + output, {
    flag: "wx",
    mode: 0o600,
  });
  yield* syncFile(path.join(root, ".history-import"));
  if ((yield* batch(source)).id !== id) return yield* reject("snapshot changed");
  if (yield* fs.exists(target)) return yield* reject("destination exists");
  yield* fs.rename(root, target);
  return { status: "imported", receipt: output, summary };
});

export const migrateHistory = (input: Request) =>
  run(input).pipe(
    Effect.scoped,
    Effect.provideService(References.MinimumLogLevel, "None"),
    Effect.catchCause((cause) => {
      const error = Cause.squash(cause);
      return Effect.fail(
        isHistoryImportError(error) ? error : reject("snapshot or filesystem rejected"),
      );
    }),
  );

const command = Command.make(
  "migrate-history",
  {
    mode: Flag.Literals("mode", ["preview", "import", "rollback"]),
    source: Flag.String("source").pipe(Flag.optional),
    target: Flag.String("target"),
    receipt: Flag.String("receipt").pipe(Flag.optional),
  },
  (flags) =>
    migrateHistory({
      ...flags,
      source: Option.getOrUndefined(flags.source),
      receipt: Option.getOrUndefined(flags.receipt),
    }).pipe(Effect.flatMap((result) => Console.log(JSON.stringify(result)))),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0", renderErrors: false }).pipe(
    Effect.tapError((error) =>
      Console.error(
        isHistoryImportError(error) ? error.reason : "Invalid history import arguments",
      ),
    ),
    Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
    NodeRuntime.runMain({ disableErrorReporting: true }),
  );
}
