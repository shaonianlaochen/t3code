import type { ProjectId, WorktreeInventory } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { storageCleanupActivityAt, storageCleanupThreadIdle } from "../storageCleanup.ts";
import * as Effect from "effect/Effect";
import type { GitVcsDriver } from "../vcs/GitVcsDriver.ts";

const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export const readStorageState = Effect.fn("WorktreeInspector.storageState")(function* (
  git: GitVcsDriver["Service"],
  cwd: string,
  head: string,
) {
  const read = (args: string[], stdin?: string) =>
    git
      .execute({
        operation: "WorktreeInspector.storageState",
        cwd,
        ...(stdin === undefined ? {} : { stdin }),
        args: [
          "--no-replace-objects",
          "-c",
          "core.fsmonitor=false",
          "-c",
          "core.untrackedCache=false",
          ...args,
        ],
        env: {
          GIT_CONFIG: undefined,
          GIT_OPTIONAL_LOCKS: "0",
          GIT_NO_LAZY_FETCH: "1",
          GIT_TERMINAL_PROMPT: "0",
        },
        timeoutMs: 5000,
        maxOutputBytes: 512 * 1024,
      })
      .pipe(
        Effect.map((r) =>
          r.stdoutTruncated || r.exitCode !== 0 || r.stderr.trim() ? null : r.stdout,
        ),
        Effect.orElseSucceed(() => null),
      );
  // Status skips hidden index entries and can execute a configured clean or process filter.
  const index = yield* read(["ls-files", "--stage", "-v", "-z"]);
  const records = index?.split("\0").filter(Boolean);
  let safe = records?.every(
    (entry) => /^H (100644|100755|120000) [0-9a-f]+ 0\t/.test(entry) && !entry.includes("\ufffd"),
  );
  if (safe && records?.length) {
    const paths = records.map((entry) => entry.slice(entry.indexOf("\t") + 1));
    const attributes = yield* read(
      ["check-attr", "-z", "--stdin", "filter"],
      paths.join("\0") + "\0",
    );
    const values = attributes?.split("\0");
    safe =
      values?.length === paths.length * 3 + 1 &&
      paths.every(
        (file, i) =>
          values[i * 3] === file &&
          values[i * 3 + 1] === "filter" &&
          (values[i * 3 + 2] === "unspecified" || values[i * 3 + 2] === "unset"),
      );
  }
  // A literal filter name can also be "unset" or "unspecified". Disable configured
  // commands for this invocation, including when attributes change between reads.
  const overrides: string[] = [];
  if (safe) {
    const names = yield* read(["config", "--null", "--name-only", "--list"]);
    const filters = names?.split("\0").filter((key) => /^filter\..*\.(clean|process)$/i.test(key));
    if (!filters || filters.length > 64) safe = false;
    else
      for (const key of filters) {
        if (
          !/^filter\.[a-z0-9._-]{1,128}\.(clean|process)$/i.test(key) ||
          /^filter\.(unset|unspecified)\./i.test(key)
        ) {
          safe = false;
          break;
        }
        overrides.push("-c", key + "=");
      }
  }
  const status = safe
    ? yield* read([
        ...overrides,
        "status",
        "--porcelain=v1",
        "-z",
        "--no-renames",
        "--untracked-files=normal",
        "--ignored=matching",
        "--ignore-submodules=none",
      ])
    : null;
  const entries = status?.split("\0").filter(Boolean);
  const state = {
    localChanges: entries?.some((line) => !line.startsWith("!! ")) ?? null,
    ignored: entries?.some((line) => line.startsWith("!! ")) ?? null,
  };
  const unknown = { ...state, baseline: null, baselineHead: null, included: null };
  if (!objectId.test(head) || /^0+$/.test(head)) return unknown;
  const ref = (yield* read(["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]))?.trimEnd();
  if (!ref?.startsWith("refs/remotes/origin/")) return unknown;
  const baselineHead = (yield* read([
    "rev-parse",
    "--verify",
    "--end-of-options",
    ref + "^{commit}",
  ]))?.trim();
  if (!baselineHead || !objectId.test(baselineHead)) return unknown;
  const baseline = ref.slice("refs/remotes/".length);
  const shallow = (yield* read(["rev-parse", "--is-shallow-repository"]))?.trim();
  const base =
    shallow === "false" ? (yield* read(["merge-base", "--all", baselineHead, head]))?.trim() : null;
  return {
    ...state,
    baseline,
    baselineHead,
    included: base && objectId.test(base) ? base === head : null,
  };
});

export const taskActivity = Effect.fn("WorktreeInspector.taskActivity")(function* (
  projections: ProjectionStoreV2["Service"],
  projectId: ProjectId,
  tree: WorktreeInventory["trees"][number],
  truncated: boolean,
  taskFolder: boolean,
) {
  const unknown = {
    lastActivity: null,
    settledAt: null,
    pinned: false,
    idle: null,
    explicit: false,
    taskFolder,
  };
  if (truncated || !tree.threads.length || tree.threads.length > 20) return unknown;
  const rows = yield* Effect.forEach(tree.threads, (t) =>
    projections.getThreadShell(t.id).pipe(Effect.orElseSucceed(() => null)),
  );
  const shells = rows.filter((s) => s !== null);
  if (
    shells.length !== rows.length ||
    shells.some(
      (t, i) =>
        t.id !== tree.threads[i]?.id ||
        t.projectId !== projectId ||
        (!taskFolder && t.worktreePath !== null && t.worktreePath !== tree.path),
    )
  )
    return unknown;
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  // A possible automatic resumption holds the checkout even when policy is not available.
  const idle = shells.every((t) =>
    storageCleanupThreadIdle(t, now, {
      autoResumeLimitedThreads: true,
      snoozeLimitedThreads: true,
    }),
  );
  return {
    pinned: shells.some((t) => t.pinnedAt != null),
    lastActivity: DateTime.formatIso(
      DateTime.makeUnsafe(Math.max(...shells.map(storageCleanupActivityAt))),
    ),
    settledAt: shells.every((t) => t.settledAt !== null)
      ? DateTime.formatIso(
          DateTime.makeUnsafe(Math.max(...shells.map((t) => DateTime.toEpochMillis(t.settledAt!)))),
        )
      : null,
    explicit: shells.every((t) => t.worktreePath !== null),
    idle,
    taskFolder,
  };
});
