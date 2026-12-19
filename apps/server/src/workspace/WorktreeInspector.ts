import {
  ThreadId,
  type GitGraphInput,
  type GitGraphPage,
  VcsRepositoryDetectionError,
  type ReviewDiffPreviewError,
  type WorktreeInventory,
  type WorktreeInventoryInput,
  type WorktreeSpace,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { isNetworkPath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { makeDiskReader } from "../resourceTelemetry/HostResources.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { isFilesystemRoot } from "../worktreesDirectory.ts";
import { isWithinRoot } from "./KnownWorkspaces.ts";
import * as TaskFolderStore from "./TaskFolderStore.ts";
import { readGitGraph } from "./gitGraph.ts";
import { readStorageState, taskActivity } from "./storagePreview.ts";
import { measureWorktreeSpace } from "./worktreeSpace.ts";

export function parseInventory(stdout: string) {
  return stdout.split("\0\0").flatMap((record, index) => {
    const fields = record.split("\0");
    const read = (key: string) =>
      fields.find((field) => field.startsWith(key + " "))?.slice(key.length + 1);
    const has = (key: string) => fields.includes(key) || read(key) !== undefined;
    const path = read("worktree");
    if (!path || has("bare")) return [];
    return [
      {
        path,
        main: index === 0,
        head: read("HEAD") ?? "",
        branch: read("branch")?.replace(/^refs\/heads\//, "") ?? null,
        locked: has("locked"),
        prunable: has("prunable"),
      },
    ];
  });
}

export class WorktreeInspector extends Context.Service<
  WorktreeInspector,
  {
    readonly graph: (input: GitGraphInput) => Effect.Effect<GitGraphPage, ReviewDiffPreviewError>;
    readonly inspect: (
      input: WorktreeInventoryInput,
      canReadTerminals: boolean,
    ) => Effect.Effect<WorktreeInventory, ReviewDiffPreviewError>;
  }
>()("t3/workspace/WorktreeInspector") {}

const make = Effect.gen(function* () {
  const digest = yield* Digest.Digest;
  const projections = yield* ProjectionStoreV2;
  const folders = yield* TaskFolderStore.TaskFolderStore;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const terminals = yield* TerminalManager.TerminalManager;
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scan = yield* Semaphore.make(1);
  const readDisk = makeDiskReader();
  const operation = "WorktreeInspector.inspect";
  const failure = (detail: string) =>
    new VcsRepositoryDetectionError({ operation, cwd: "", detail });
  const unavailable = () => failure("Worktree inventory unavailable. Refresh the project.");
  const same = (a: string, b: string) => path.relative(a, b) === "";
  const taskKey = (location: string) =>
    path.sep === "\\" ? path.resolve(location).toLowerCase() : path.resolve(location);
  const run = (cwd: string, args: readonly string[], stdin?: string) =>
    git
      .execute({
        operation,
        cwd,
        args,
        maxOutputBytes: 512 * 1024,
        timeoutMs: 5000,
        env: { GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
        ...(stdin === undefined ? {} : { stdin, allowNonZeroExit: true }),
      })
      .pipe(
        Effect.flatMap((result) =>
          result.stdoutTruncated || result.exitCode > (stdin === undefined ? 0 : 1)
            ? Effect.fail(unavailable())
            : Effect.succeed(result.stdout),
        ),
      );
  const readBindings = (projectId: string) =>
    sql<{
      id: string;
      title: string;
      root: string | null;
      scheduled: number;
      active: number;
      archived: number;
    }>`
    SELECT t.thread_id AS id, substr(t.title,1,160) AS title,
           json_extract(t.payload_json,'$.worktreePath') AS root, t.archived_at IS NOT NULL AS archived,
           EXISTS (SELECT 1 FROM scheduled_tasks s WHERE s.thread_id=t.thread_id AND s.enabled=1) AS scheduled,
           EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id
             AND r.status IN ('preparing','starting','running','waiting','queued')) AS active
    FROM orchestration_v2_projection_threads t
    WHERE t.project_id=${projectId} AND t.deleted_at IS NULL
    ORDER BY t.archived_at IS NOT NULL, t.updated_at DESC LIMIT 501
  `.pipe(NodeSqliteClient.readOnly, Effect.mapError(unavailable));

  // Only path membership is needed to protect bindings outside this project.
  const externalRoots = (projectId: string) =>
    sql<{ root: string }>`
    SELECT workspace_root AS root FROM projection_projects
      WHERE project_id <> ${projectId} AND deleted_at IS NULL
    UNION SELECT json_extract(f.value,'$.path') FROM projection_projects p,
      json_each(p.tracked_folders_json) f WHERE p.project_id <> ${projectId} AND p.deleted_at IS NULL
    UNION SELECT json_extract(payload_json,'$.worktreePath') FROM orchestration_v2_projection_threads
      WHERE project_id <> ${projectId} AND deleted_at IS NULL
    LIMIT 2001
  `.pipe(NodeSqliteClient.readOnly, Effect.mapError(unavailable));

  const resolve = Effect.fn("WorktreeInspector.resolve")(function* (input: WorktreeInventoryInput) {
    const project = Option.getOrNull(
      yield* projects.getShell(input.projectId).pipe(Effect.mapError(unavailable)),
    );
    if (!project) return yield* unavailable();
    const cwd = input.repository ?? project.workspaceRoot;
    if (
      cwd !== project.workspaceRoot &&
      !project.trackedFolders?.some((folder) => folder.path === cwd)
    )
      return yield* unavailable();
    if (!path.isAbsolute(cwd) || isNetworkPath(cwd)) return yield* unavailable();
    const root = yield* fs.realPath(cwd).pipe(Effect.mapError(unavailable));
    if (isFilesystemRoot(root, path)) return yield* unavailable();
    const registrations = parseInventory(
      yield* run(root, ["worktree", "list", "--porcelain", "-z"]),
    );
    return { project, cwd, root, registrations };
  });
  const verifyCheckout = Effect.fnUntraced(function* (root: string, checkoutPath: string) {
    const identity = (dir: string) =>
      run(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).pipe(
        Effect.map((value) => value.replace(/\n$/, "")),
      );
    const common = yield* identity(root);
    const checkout = (yield* run(checkoutPath, ["rev-parse", "--show-toplevel"])).replace(
      /\n$/,
      "",
    );
    if (!same(checkoutPath, checkout) || !same(yield* identity(checkoutPath), common))
      return yield* unavailable();
    return common;
  });
  const inventory = Effect.fnUntraced(function* (
    input: WorktreeInventoryInput,
    canReadTerminals: boolean,
  ) {
    const { project, cwd, root, registrations } = yield* resolve(input);
    const bindings = yield* readBindings(project.id);
    const external = yield* externalRoots(project.id);
    const protectedPaths = new Set(external.flatMap(({ root }) => (root ? [root] : [])));
    const tasks = new Map<string, { projectPath: string; root: string }>();
    for (const folder of yield* folders.list.pipe(Effect.mapError(unavailable))) {
      for (const repo of folder.repositories) {
        if (folder.projectId !== project.id) protectedPaths.add(repo.worktreePath);
        else if (same(repo.repositoryPath, cwd)) tasks.set(taskKey(repo.worktreePath), folder);
      }
    }
    const truncated = registrations.length > 100 || bindings.length > 500 || external.length > 2000;
    const open = canReadTerminals ? yield* terminals.listMetadata : [];
    const trees = yield* Effect.forEach(
      registrations.slice(0, 100),
      (tree) =>
        Effect.gen(function* () {
          const local =
            path.isAbsolute(tree.path) &&
            !isNetworkPath(tree.path) &&
            !isFilesystemRoot(tree.path, path);
          const actual =
            local && !tree.prunable
              ? yield* fs.realPath(tree.path).pipe(Effect.orElseSucceed(() => null))
              : null;
          const accessible = actual !== null && same(actual, tree.path);
          const task = tasks.get(taskKey(tree.path));
          const matches = (location: string) =>
            same(location, tree.path) || (task !== undefined && same(location, task.projectPath));
          const guard = task?.root ?? tree.path;
          const protectedTree =
            external.length > 2000 ||
            [...protectedPaths].some(
              (location) =>
                matches(location) ||
                isWithinRoot(path, location, guard) ||
                isWithinRoot(path, guard, location),
            );
          const terminal = canReadTerminals
            ? open.some(
                (term) =>
                  (term.status === "starting" || term.status === "running") &&
                  (isWithinRoot(path, term.cwd, tree.path) ||
                    (task !== undefined && isWithinRoot(path, term.cwd, task.root)) ||
                    (term.worktreePath != null &&
                      (matches(term.worktreePath) ||
                        isWithinRoot(path, term.worktreePath, guard)))),
              )
            : null;
          const threads = bindings
            .slice(0, 500)
            .filter((row) => matches(row.root ?? root))
            .map((row) => ({
              id: ThreadId.make(row.id),
              title: row.title || row.id,
              archived: !!row.archived,
              active: !!row.active,
              scheduled: !!row.scheduled,
            }));
          return { ...tree, accessible, threads, terminal, protected: protectedTree };
        }),
      { concurrency: 4 },
    );
    return { trees, tasks, truncated, root };
  });
  const inspect: WorktreeInspector["Service"]["inspect"] = Effect.fn("WorktreeInspector.inspect")(
    function* (input, canReadTerminals) {
      const before = yield* inventory(input, canReadTerminals);
      const { root } = before;
      let { trees, truncated } = before;
      const target = input.measure;
      const tree = target && trees.find((t) => t.path === target.path && t.head === target.head);
      if (target && (!tree?.accessible || (target.common && !tree.main)))
        return yield* unavailable();
      const disk = yield* readDisk(tree?.path ?? root);
      let space: WorktreeSpace | null = null;
      if (tree && target) {
        const common = yield* verifyCheckout(root, tree.path);
        const directory = target.common ? path.join(tree.path, ".git", "objects") : tree.path;
        if (target.common && !same(common, path.dirname(directory))) return yield* unavailable();
        const real = yield* fs.realPath(directory).pipe(Effect.mapError(unavailable));
        if (!same(real, directory)) return yield* unavailable();
        const initialActivity =
          target.preview && !target.common
            ? yield* taskActivity(
                projections,
                input.projectId,
                tree,
                truncated,
                before.tasks.has(taskKey(tree.path)),
              )
            : null;
        const { candidates, groups, ...sizes } = yield* measureWorktreeSpace(
          real,
          target.common,
        ).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.mapError(unavailable),
        );
        // Only count ignored Vite output on a filesystem with known block accounting.
        let cache: number | null = null;
        if (
          !target.common &&
          !tree.locked &&
          !tree.protected &&
          tree.terminal === false &&
          !truncated &&
          tree.threads.length > 0 &&
          !tree.threads.some((t) => t.active || t.scheduled) &&
          !sizes.incomplete &&
          sizes.allocated !== null &&
          disk?.type === 0xef53
        ) {
          const ignored =
            candidates.size === 0
              ? ""
              : yield* run(
                  tree.path,
                  ["check-ignore", "-z", "--stdin"],
                  [...candidates.keys()].join("\0") + "\0",
                ).pipe(Effect.orElseSucceed(() => null));
          if (ignored !== null)
            cache = ignored
              .split("\0")
              .reduce((total, name) => total + (candidates.get(name) ?? 0), 0);
        }
        if (initialActivity) {
          const state = yield* readStorageState(git, tree.path, tree.head);
          const after = yield* inventory(input, canReadTerminals);
          const current = after.trees.find((t) => t.path === tree.path);
          if (
            !current?.accessible ||
            after.root !== root ||
            current.head !== tree.head ||
            current.branch !== tree.branch ||
            (yield* verifyCheckout(root, current.path)) !== common
          )
            return yield* unavailable();
          trees = after.trees;
          truncated = after.truncated || before.truncated;
          const tasks = yield* taskActivity(
            projections,
            input.projectId,
            current,
            truncated,
            after.tasks.has(taskKey(tree.path)),
          );
          const changed = !Equal.equals(tree, current) || !Equal.equals(tasks, initialActivity);
          space = {
            ...sizes,
            cache: changed || truncated ? null : cache,
            preview: { groups, ...tasks, ...state, changed },
          };
        } else space = { ...sizes, cache };
      }
      return {
        trees,
        truncated,
        space,
        measuredAt: DateTime.formatIso(yield* DateTime.now),
        volume: disk && { capacity: disk.total, available: disk.free, freeFiles: disk.freeFiles },
      };
    },
  );
  return WorktreeInspector.of({
    graph: Effect.fn("WorktreeInspector.graph")(function* (input: GitGraphInput) {
      const { root, registrations } = yield* resolve(input);
      const checkout = input.checkout;
      if (checkout !== undefined) {
        if (
          !registrations.some((t) => t.path === checkout && !t.prunable) ||
          !path.isAbsolute(checkout) ||
          isNetworkPath(checkout) ||
          isFilesystemRoot(checkout, path)
        )
          return yield* unavailable();
        if (!same(yield* fs.realPath(checkout).pipe(Effect.mapError(unavailable)), checkout))
          return yield* unavailable();
        yield* verifyCheckout(root, checkout);
      }
      return yield* readGitGraph(git, digest, checkout ?? root, registrations, input);
    }),
    inspect: Effect.fn("WorktreeInspector.query")(
      (input: WorktreeInventoryInput, terminalsAllowed: boolean) =>
        input.measure
          ? scan.withPermits(1)(inspect(input, terminalsAllowed))
          : inspect(input, terminalsAllowed),
    ),
  });
});

export const layer = Layer.effect(WorktreeInspector, make);
