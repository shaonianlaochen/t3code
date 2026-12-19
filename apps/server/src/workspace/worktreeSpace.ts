import type { WorktreeSpace } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { WorktreeScanIO } from "./WorkspaceFileSystem.ts";
import { WorktreeDirectories } from "./worktreeDirectories.ts";
import { WorktreeLinks } from "./worktreeLinks.ts";

// Path conventions describe usage only. They never establish ownership or recoverability.
function storageGroup(relative: string) {
  if (
    /(^|\/)(backup[s]?|rollback|archives?)(\/|$)|\.(zip|tar|tgz|gz|7z|bak|xz|zst)$/i.test(relative)
  )
    return "archives";
  if (/(^|\/)(\.vite|\.cache|\.turbo|\.parcel-cache)(\/|$)/.test(relative)) return "cache";
  if (/(^|\/)(node_modules|\.pnpm-store|vendor|\.venv)(\/|$)/.test(relative)) return "dependencies";
  if (/(^|\/)(dist|build|out|target|coverage|\.next)(\/|$)/.test(relative)) return "build";
  if (
    /\.(?:[cm]?[jt]sx?|css|html|vue|svelte|swift|kt|java|py|go|rs|c|cpp|h|cs|rb|php|sh)$/i.test(
      relative,
    )
  )
    return "source";
  return "other";
}

const PAGE_SIZE = 128;
const MAX_CACHE_PATH_BYTES = 256 * 1024;

export const measureWorktreeSpace = Effect.fn("measureWorktreeSpace")(function* (
  root: string,
  common: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const io = yield* WorktreeScanIO;
  const initial = yield* Effect.uninterruptible(fs.lstat(root));
  let links: WorktreeLinks | undefined;
  const candidates = new Map<string, number>();
  let namesSize = 0;
  let allocated = 0;
  let logical = 0;
  let counted = false;
  let reliable = true;
  let logicalSafe = true;
  let incomplete: WorktreeSpace["incomplete"] = null;
  const groups = {
    source: 0,
    dependencies: 0,
    build: 0,
    cache: 0,
    archives: 0,
    linked: 0,
    other: 0,
  };
  const directories = new WorktreeDirectories();
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  const inspectEntry = (file: string, stat: Awaited<ReturnType<typeof io.lstat>>) => {
    if (stat.isSymbolicLink()) return;
    if (BigInt.asUintN(64, stat.dev) !== initial.dev) {
      incomplete = "volume";
      return;
    }
    if (stat.isDirectory()) {
      directories.push(file, stat.size);
      return;
    }
    if (!stat.isFile()) return;
    const count = stat.nlink;
    const bytes = Number(stat.blocks) * 512;
    if (!count || count < 0n || !stat.ino || stat.ino < -(1n << 63n) || stat.ino >= 1n << 64n) {
      incomplete = "changed";
      return;
    }
    const ino = BigInt.asUintN(64, stat.ino);
    if (!Number.isSafeInteger(bytes) || bytes < 0 || stat.blocks == null) reliable = false;
    if (count > 1n) links ??= new WorktreeLinks();
    if (links) {
      const result = links.record(ino, count, bytes);
      if (result === "alias") return;
      if (result !== "first") {
        incomplete = result;
        return;
      }
    }
    counted = true;
    logical += Number(stat.size);
    allocated += bytes;
    if (!Number.isSafeInteger(logical) || stat.size < 0n) {
      logicalSafe = false;
      incomplete = "limit";
    }
    if (!Number.isSafeInteger(allocated)) reliable = false;
    if (common) return;
    if (count !== 1n) {
      groups.linked += bytes;
      return;
    }
    const relative = file.slice(prefix.length).replaceAll(path.sep, "/");
    groups[storageGroup(relative)] += bytes;
    if (/(?:^|\/)node_modules\/\.vite\/deps\/[^/]+\.js(?:\.map)?$/.test(relative)) {
      namesSize += relative.length * 4 + 1;
      if (namesSize <= MAX_CACHE_PATH_BYTES) candidates.set(relative, bytes);
      else incomplete = "limit";
    }
  };

  const batch = (files: string[], signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      let cursor = 0;
      let active = 0;
      let failed = false;
      // Native lstat can't be cancelled. Stop dispatch first and drain every outstanding callback.
      const dispatch = () => {
        while (!signal.aborted && !failed && active < 4 && cursor < files.length) {
          const file = files[cursor++]!;
          active++;
          try {
            io.statEntry(file, (stat) => {
              active--;
              if (!stat) failed = true;
              else if (!failed && !signal.aborted) {
                try {
                  inspectEntry(file, stat);
                } catch {
                  failed = true;
                }
              }
              dispatch();
            });
          } catch {
            active--;
            failed = true;
          }
        }
        if (active) return;
        if (failed) reject(new Error("Worktree entry inaccessible"));
        else resolve();
      };
      dispatch();
    });

  const walkDirectories = async (signal: AbortSignal) => {
    directories.push(root, initial.size);
    while (!signal.aborted) {
      const next = directories.pop();
      if (!next) return;
      const { directory, small } = next;
      if ((await io.realPath(directory)) !== directory) {
        incomplete = "changed";
        continue;
      }
      if (signal.aborted) return;
      // Native directory entries are single path segments under a canonical parent.
      const parent = directory === root ? prefix : directory + path.sep;
      const files: string[] = [];
      // Size is only a hint for enumeration. Opening a stream per tiny directory is costly.
      if (small) {
        const names = await io.names(directory);
        if (signal.aborted) return;
        if (directory !== root && names.includes(".git")) {
          incomplete = "nested";
          continue;
        }
        for (const name of names) {
          if (name === ".git") continue;
          files.push(parent + name);
          if (files.length < PAGE_SIZE) continue;
          await batch(files, signal);
          if (signal.aborted) return;
          files.length = 0;
        }
      } else {
        // Exclude a nested checkout before counting any page, even if .git sorts last.
        if (directory !== root) {
          try {
            await io.lstat(parent + ".git");
            incomplete = "nested";
            continue;
          } catch (error) {
            if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
              throw error;
          }
          if (signal.aborted) return;
        }
        const handle = await io.open(directory, PAGE_SIZE);
        if (signal.aborted) return handle.close();
        for await (const entry of handle) {
          if (signal.aborted) return;
          if (entry.name === ".git") {
            if (directory === root) continue;
            incomplete = "changed";
            files.length = 0;
            break;
          }
          if (entry.isSymbolicLink()) continue;
          files.push(parent + entry.name);
          if (files.length < PAGE_SIZE) continue;
          await batch(files, signal);
          if (signal.aborted) return;
          files.length = 0;
        }
      }
      if (files.length) await batch(files, signal);
    }
  };
  const walk = Effect.callback<void, "inaccessible">((resume, signal) => {
    const drained = walkDirectories(signal).then(
      () => resume(Effect.void),
      () => resume(Effect.fail("inaccessible")),
    );
    return Effect.promise(() => drained);
  });
  const result = yield* walk.pipe(
    Effect.ensuring(
      Effect.sync(() => {
        directories.dispose();
        links?.dispose();
      }),
    ),
    Effect.timeoutOption("30 seconds"),
    Effect.option,
  );
  if (Option.isNone(result)) incomplete = "inaccessible";
  else if (Option.isNone(result.value)) incomplete = "timeout";
  const current = yield* Effect.uninterruptible(fs.lstat(root));
  if (
    initial.type !== "Directory" ||
    current.type !== "Directory" ||
    initial.dev !== current.dev ||
    !Option.contains(
      current.ino,
      Option.getOrElse(initial.ino, () => -1n),
    )
  )
    incomplete = "changed";
  const shared = links?.shared ?? 0;
  return {
    logical: !logicalSafe || (incomplete && !counted) ? null : logical,
    allocated: reliable && (!incomplete || counted) ? allocated : null,
    shared: reliable && !incomplete ? (common ? allocated : shared) : null,
    incomplete,
    groups:
      reliable && !incomplete
        ? groups
        : {
            source: null,
            dependencies: null,
            build: null,
            cache: null,
            archives: null,
            linked: null,
            other: null,
          },
    candidates,
  };
});
