import type { WorktreeSpace } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

const MAX_LINKS = 200_000;
const MAX_CACHE_PATH_BYTES = 256 * 1024;

export const measureWorktreeSpace = Effect.fn("measureWorktreeSpace")(function* (
  root: string,
  common: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const initial = yield* fs.lstat(root);
  const links = new Map<bigint, { remaining: bigint; bytes: number }>();
  const candidates = new Map<string, number>();
  let namesSize = 0;
  let allocated = 0;
  let logical = 0;
  let counted = false;
  let reliable = true;
  let incomplete: WorktreeSpace["incomplete"] = null;
  const directories = [root];
  const walk = Effect.gen(function* () {
    while (directories.length) {
      const directory = directories.pop()!;
      if ((yield* fs.realPath(directory)) !== directory) {
        incomplete = "changed";
        continue;
      }
      const entries = yield* fs.readDirectoryEntries(directory);
      if (directory !== root && entries.some((entry) => entry.name === ".git")) {
        incomplete = "nested";
        continue;
      }
      for (let i = 0; i < entries.length; i += 128) {
        yield* Effect.forEach(
          entries.slice(i, i + 128),
          (entry) =>
            Effect.gen(function* () {
              if (entry.name === ".git" || entry.type === "SymbolicLink") return;
              const file = path.join(directory, entry.name);
              const stat = yield* fs.lstat(file);
              if (stat.dev !== initial.dev) {
                incomplete = "volume";
                return;
              }
              if (stat.type === "Directory") {
                directories.push(file);
                return;
              }
              if (stat.type !== "File") return;
              const count = Option.getOrNull(stat.nlink);
              const ino = Option.getOrNull(stat.ino);
              const blocks = Option.getOrNull(stat.blocks);
              const bytes = Number(blocks ?? 0n) * 512;
              if (blocks === null || count === null || ino === null || !ino) reliable = false;
              if (count !== null && count > 1n && ino) {
                const previous = links.get(ino);
                if (previous) {
                  previous.remaining--;
                  if (previous.remaining < 0n || previous.bytes !== bytes) incomplete = "changed";
                  return;
                }
                if (links.size >= MAX_LINKS) {
                  incomplete = "limit";
                  return;
                }
                links.set(ino, { remaining: count - 1n, bytes });
              }
              counted = true;
              logical += Number(stat.size);
              allocated += bytes;
              if (common || count !== 1n) return;
              const relative = path.relative(root, file).split(path.sep).join("/");
              if (/(?:^|\/)node_modules\/\.vite\/deps\/[^/]+\.js(?:\.map)?$/.test(relative)) {
                namesSize += relative.length * 4 + 1;
                if (namesSize <= MAX_CACHE_PATH_BYTES) candidates.set(relative, bytes);
                else incomplete = "limit";
              }
            }),
          { concurrency: 4, discard: true },
        );
      }
    }
  });
  const result = yield* walk.pipe(Effect.timeoutOption("30 seconds"), Effect.option);
  if (Option.isNone(result)) incomplete = "inaccessible";
  else if (Option.isNone(result.value)) incomplete = "timeout";
  const current = yield* fs.lstat(root);
  if (
    initial.type !== "Directory" ||
    initial.dev !== current.dev ||
    !Option.contains(
      current.ino,
      Option.getOrElse(initial.ino, () => -1n),
    )
  )
    incomplete = "changed";
  let shared = 0;
  for (const link of links.values()) if (link.remaining > 0n) shared += link.bytes;
  return {
    logical: incomplete && !counted ? null : logical,
    allocated: reliable && (!incomplete || counted) ? allocated : null,
    shared: reliable && !incomplete ? (common ? allocated : shared) : null,
    incomplete,
    candidates,
  };
});
