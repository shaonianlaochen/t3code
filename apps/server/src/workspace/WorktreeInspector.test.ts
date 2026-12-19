import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolderStore from "./TaskFolderStore.ts";
import { WorktreeScanIO } from "./WorkspaceFileSystem.ts";
import * as Inspector from "./WorktreeInspector.ts";
import { measureWorktreeSpace } from "./worktreeSpace.ts";

it("preserves NUL-delimited paths and missing locked registrations", () => {
  const result = Inspector.parseInventory(
    "worktree /project\0HEAD 12\0branch refs/heads/main\0\0worktree /a b\nç\0HEAD 34\0detached\0locked reason\0prunable stale\0\0",
  );
  expect(result).toMatchObject([
    { main: true, branch: "main" },
    { main: false, path: "/a b\nç", locked: true, prunable: true, branch: null },
  ]);
});

it.live(
  "counts sparse blocks, local aliases and outside links separately without following symlinks",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const root = dir + "/repo";
      yield* fs.makeDirectory(root);
      yield* fs.writeFileString(root + "/one", "abc");
      yield* fs.writeFileString(root + "/two", "xy");
      yield* fs.writeFileString(root + "/hole", "");
      yield* fs.truncate(root + "/hole", 1024 * 1024);
      yield* fs.link(root + "/one", root + "/alias");
      yield* fs.link(root + "/two", dir + "/elsewhere");
      yield* fs.symlink(dir, root + "/loop");
      const bytes = yield* Effect.forEach(["one", "two", "hole"], (name) =>
        fs
          .stat(root + "/" + name)
          .pipe(Effect.map((stat) => Number(Option.getOrThrow(stat.blocks)) * 512)),
      );
      const result = yield* measureWorktreeSpace(root, false);
      expect(result).toMatchObject({
        logical: 1024 * 1024 + 5,
        allocated: bytes.reduce((a, b) => a + b, 0),
        shared: bytes[1],
        incomplete: null,
      });
      yield* fs.makeDirectory(root + "/nested/.git", { recursive: true });
      yield* fs.writeFileString(root + "/nested/other", "preserve");
      expect(yield* measureWorktreeSpace(root, false)).toMatchObject({
        logical: result.logical,
        incomplete: "nested",
        shared: null,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("distinguishes failed, changed and cross-volume scans from empty checkouts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const io = yield* WorktreeScanIO;
    const dir = yield* fs.makeTempDirectoryScoped();
    const scan = (overrides: Partial<typeof io>) =>
      measureWorktreeSpace(dir, false).pipe(
        Effect.provideService(WorktreeScanIO, { ...io, ...overrides }),
      );
    expect(yield* scan({})).toMatchObject({ logical: 0, allocated: 0, shared: 0 });
    yield* fs.writeFileString(dir + "/file", "data");
    const unknown = { logical: null, allocated: null, shared: null };
    expect(yield* scan({ realPath: () => io.realPath(dir + "/missing") })).toMatchObject({
      ...unknown,
      incomplete: "inaccessible",
    });
    const overrideStat = (patch: Partial<Awaited<ReturnType<typeof io.lstat>>>) =>
      scan({
        statEntry: (file, done) =>
          io.statEntry(file, (stat) => done(stat && Object.assign(stat, patch))),
      });
    const stat = yield* Effect.promise(() => io.lstat(dir));
    expect(yield* overrideStat({ dev: stat.dev + 1n })).toMatchObject({
      ...unknown,
      incomplete: "volume",
    });
    expect(yield* overrideStat({ ino: (1n << 64n) + 1n })).toMatchObject({
      ...unknown,
      incomplete: "changed",
    });
    expect(yield* overrideStat({ size: 1n << 53n })).toMatchObject({
      logical: null,
      shared: null,
      incomplete: "limit",
    });
    expect(yield* overrideStat({ blocks: 1n << 44n })).toMatchObject({
      allocated: null,
      shared: null,
      groups: { other: null },
    });
    yield* fs.makeDirectory(dir + "/nested/.git", { recursive: true });
    yield* fs.writeFileString(dir + "/nested/other", "data");
    expect(
      yield* scan({
        statEntry: (file, done) =>
          io.statEntry(file, (entry) => {
            if (entry?.isDirectory()) entry.size = 0n;
            done(entry);
          }),
      }),
    ).toMatchObject({ logical: 4, incomplete: "nested", shared: null });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("drains all four operations before cancellation, timeout or a failed batch returns", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const io = yield* WorktreeScanIO;
    const dir = yield* fs.makeTempDirectoryScoped();
    for (let i = 0; i < 8; i++) yield* fs.writeFileString(dir + "/" + i, "d");
    for (const mode of ["cancel", "timeout", "error"]) {
      const ready = Promise.withResolvers<void>();
      const finish: Array<() => void> = [];
      let started = 0;
      let pending = 0;
      const scan = measureWorktreeSpace(dir, false).pipe(
        Effect.provideService(WorktreeScanIO, {
          ...io,
          statEntry: (file, done) => {
            const n = ++started;
            pending++;
            if (n === 4) ready.resolve();
            const complete = () =>
              io.statEntry(file, (stat) => {
                pending--;
                done(stat);
              });
            if (mode === "error" && n === 1) {
              queueMicrotask(() => {
                pending--;
                done();
              });
            } else finish.push(complete);
          },
        }),
      );
      const fiber = yield* Effect.forkChild(scan);
      yield* Effect.promise(() => ready.promise);
      if (mode === "timeout") yield* TestClock.adjust("31 seconds");
      if (mode === "cancel") yield* Effect.forkChild(Fiber.interrupt(fiber));
      yield* Effect.yieldNow;
      const early = fiber.pollUnsafe();
      for (const complete of finish) complete();
      if (mode === "cancel") expect(yield* Fiber.await(fiber)).toMatchObject({ _tag: "Failure" });
      else
        expect(yield* Fiber.join(fiber)).toMatchObject({
          incomplete: mode === "timeout" ? "timeout" : "inaccessible",
          shared: null,
        });
      expect(early).toBeUndefined();
      expect({ started, pending }).toEqual({ started: 4, pending: 0 });
      expect(yield* measureWorktreeSpace(dir, false)).toMatchObject({
        logical: 8,
        incomplete: null,
      });
    }
  }).pipe(Effect.provide(Layer.merge(NodeServices.layer, TestClock.layer()))),
);

const fixture = Layer.mergeAll(GitVcsDriver.layer, Sqlite.layerMemory).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "worktree-inventory-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.live(
  "joins only project threads to real Git checkouts and measures on demand without changing refs",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sql = yield* SqlClient.SqlClient;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const dir = yield* fs.makeTempDirectoryScoped();
      const root = dir + "/project";
      const other = dir + "/other";
      yield* fs.makeDirectory(root);
      const run = (args: string[]) => git.execute({ cwd: root, operation: "fixture", args });
      yield* run(["init", "-b", "main"]);
      yield* fs.writeFileString(root + "/.gitignore", "node_modules/\n");
      yield* run(["add", ".gitignore"]);
      yield* run([
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "user.name=Fixture",
        "commit",
        "-m",
        "base",
      ]);
      yield* run(["worktree", "add", "--detach", other]);
      yield* run(["worktree", "lock", other]);
      yield* fs.makeDirectory(root + "/node_modules/.vite/deps", { recursive: true });
      yield* fs.writeFileString(root + "/node_modules/.vite/deps/test.js", "hello");
      const before = (yield* run(["show-ref"])).stdout;
      const projectId = ProjectId.make("project");
      for (const [id, project, checkout] of [
        ["one", "project", null],
        ["two", "project", other],
        ["three", "project", dir + "/task/project"],
        ["private", "different", other],
      ] as const) {
        yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
      VALUES (${id},${project},${id},'codex','full-access','default','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z',${JSON.stringify({ worktreePath: checkout })})`;
      }
      const store = yield* TaskFolderStore.TaskFolderStore.pipe(
        Effect.provide(TaskFolderStore.layer),
      );
      yield* store.put({
        root: dir + "/task",
        projectId,
        projectRoot: dir,
        anchor: dir,
        projectPath: dir + "/task/project",
        projectIsWorktree: false,
        repositories: [{ repositoryPath: root, worktreePath: other, name: "repo" }],
      });
      const service = yield* inspector(dir, root, projectId);
      const list = yield* service.inspect({ repository: root, projectId }, false);
      expect(list.space).toBeNull();
      expect(list.trees).toMatchObject([
        { main: true, threads: [{ title: "one" }], terminal: null },
        { locked: true, branch: null, terminal: null, protected: true },
      ]);
      expect(list.trees[1]?.threads.map((thread) => thread.id).sort()).toEqual(["three", "two"]);
      const measure = { path: root, head: list.trees[0]!.head, common: false };
      const measured = yield* service.inspect({ repository: root, projectId, measure }, true);
      expect(measured.space).toMatchObject({ logical: 19, shared: 0, incomplete: null });
      expect(measured.space?.cache === null || Number(measured.space?.cache) > 0).toBe(true);
      expect(measured.trees[0]?.protected).toBe(false);
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=${JSON.stringify({ worktreePath: root })} WHERE thread_id='private'`;
      const protectedResult = yield* service.inspect(
        { repository: root, projectId, measure },
        true,
      );
      expect(protectedResult.trees[0]?.protected).toBe(true);
      expect(protectedResult.space?.cache).toBeNull();
      expect(JSON.stringify(protectedResult)).not.toContain("private");
      const objects = yield* service.inspect(
        { repository: root, projectId, measure: { ...measure, common: true } },
        true,
      );
      expect(objects.space?.shared).toBe(objects.space?.allocated);
      expect(objects.space?.cache).toBeNull();
      for (const bad of [
        { ...measure, path: dir },
        { ...measure, head: "stale" },
      ]) {
        expect(
          yield* service
            .inspect({ repository: root, projectId, measure: bad }, true)
            .pipe(Effect.flip),
        ).toMatchObject({ _tag: "VcsRepositoryDetectionError" });
      }
      expect((yield* run(["show-ref"])).stdout).toEqual(before);
      expect(yield* fs.readFileString(root + "/node_modules/.vite/deps/test.js")).toBe("hello");
    }).pipe(Effect.provide(fixture)),
);

const inspector = Effect.fnUntraced(function* (
  dir: string,
  root: string,
  projectId: ProjectId,
  getThreadShell: ProjectionStoreV2["Service"]["getThreadShell"] = () => Effect.succeed(null),
) {
  const layer = Inspector.layer.pipe(
    Layer.provide(TaskFolderStore.layer),
    Layer.provide(Layer.mock(ProjectionStoreV2)({ getThreadShell })),
    Layer.provide(
      Layer.mock(TerminalManager.TerminalManager)({ listMetadata: Effect.succeed([]) }),
    ),
    Layer.provide(
      Layer.mock(ProjectStore.ProjectStoreV2)({
        getShell: () =>
          Effect.succeedSome({
            id: projectId,
            title: "Project",
            workspaceRoot: dir,
            trackedFolders: [{ path: root, name: "repo" }],
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          }),
      }),
    ),
  );
  const service = yield* Inspector.WorktreeInspector.pipe(Effect.provide(layer));
  return service;
});

it.live("pages an immutable Git DAG, resolves multiple parents and separates checkout edits", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const dir = yield* fs.makeTempDirectoryScoped();
    const root = dir + "/project";
    yield* fs.makeDirectory(root);
    const run = (args: string[], stdin?: string) =>
      git
        .execute({
          cwd: root,
          operation: "graph.fixture",
          args: ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
          ...(stdin ? { stdin } : {}),
        })
        .pipe(Effect.map((r) => r.stdout.trim()));
    const projectId = ProjectId.make("project");
    const service = yield* inspector(dir, root, projectId);
    const input = { projectId, repository: root };
    yield* run(["init", "-b", "main"]);
    expect((yield* service.graph(input)).commits).toEqual([]);
    const history = Array.from(
      { length: 105 },
      (_, i) => `commit refs/heads/main
committer Fixture <fixture@example.invalid> ${1700000000 + i} +0000
data 4
base

`,
    ).join("");
    yield* run(["fast-import", "--quiet"], history);
    const base = yield* run(["rev-parse", "HEAD"]);
    yield* run(["update-ref", "refs/remotes/origin/main", base]);
    yield* run(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    for (const name of ["left", "right"]) {
      yield* run(["switch", "-c", name, "main"]);
      yield* fs.writeFileString(root + "/" + name, name);
      yield* run(["add", name]);
      yield* run(["commit", "-m", name]);
    }
    yield* run(["switch", "main"]);
    yield* run(["commit", "--allow-empty", "-m", "main edit"]);
    yield* run(["merge", "--no-ff", "left", "right", "-m", "join"]);
    yield* run(["tag", "v1"]);
    const before = yield* run(["show-ref"]);
    const first = yield* service.graph(input);
    expect(first.remoteMain).toBe("refs/remotes/origin/main");
    expect(first.refs.filter((ref) => ref.hash === first.head)).toHaveLength(2);
    const head = first.commits[0]!;
    expect(head.parents).toEqual((yield* run(["show", "-s", "--format=%P", "HEAD"])).split(" "));
    expect(head.parents).toHaveLength(3);
    expect(first.next).toBe(100);
    const cursor = { ...input, snapshot: first.snapshot, offset: first.next! };
    const second = yield* service.graph(cursor);
    expect(second.next).toBeNull();
    expect([...first.commits, ...second.commits].map((c) => c.hash)).toEqual(
      (yield* run(["rev-list", "--topo-order", "HEAD"])).split("\n"),
    );
    const query = { ...input, snapshot: first.snapshot };
    for (const [parent, id] of head.parents.entries()) {
      const view = yield* service.graph({
        ...query,
        detail: { hash: head.hash, parent, kind: "commit" },
      });
      expect(view.detail?.patch?.trim()).toBe(yield* run(["diff", id, head.hash]));
    }
    const compare = yield* service.graph({
      ...query,
      detail: { hash: head.hash, parent: 0, kind: "range" },
    });
    expect(compare.detail).toMatchObject({ ahead: 4, behind: 0, base });
    expect(compare.detail?.patch?.trim()).toBe(yield* run(["diff", base, head.hash]));
    yield* fs.writeFileString(root + "/left", "changed");
    yield* fs.writeFileString(root + "/added", "new");
    yield* run(["add", "added"]);
    yield* fs.writeFileString(root + "/untracked", "not read");
    for (const [kind, file] of [
      ["staged", "added"],
      ["unstaged", "left"],
      ["untracked", "untracked"],
    ] as const) {
      const view = yield* service.graph({ ...query, detail: { hash: head.hash, parent: 0, kind } });
      expect(view.detail?.patch).toContain(file);
      expect(view.detail?.patch).not.toContain("not read");
    }
    expect(yield* run(["show-ref"])).toBe(before);
    for (const bad of [
      { ...input, repository: dir + "/unknown" },
      { ...input, focus: "HEAD~1" },
      { ...query, detail: { hash: second.commits[0]!.hash, parent: 0, kind: "commit" as const } },
    ]) {
      expect(yield* service.graph(bad).pipe(Effect.flip)).toMatchObject({
        _tag: "VcsRepositoryDetectionError",
      });
    }
    yield* run(["worktree", "add", dir + "/linked", "left"]);
    const linked = { ...input, checkout: dir + "/linked", focus: "refs/heads/left" };
    const other = yield* service.graph(linked);
    expect(other.head).toBe(other.commits[0]?.hash);
    yield* fs.writeFileString(dir + "/linked/left", "linked edit");
    const local = yield* service.graph({
      ...linked,
      snapshot: other.snapshot,
      detail: { kind: "unstaged", hash: other.head!, parent: 0 },
    });
    expect(local.detail?.patch).toContain("+linked edit");
    expect(local.detail?.patch).not.toContain("+changed");
    expect(yield* service.graph({ ...input, checkout: dir }).pipe(Effect.flip)).toMatchObject({
      _tag: "VcsRepositoryDetectionError",
    });
    yield* run(["branch", "new-tip"]);
    expect(yield* service.graph(cursor).pipe(Effect.flip)).toMatchObject({
      _tag: "VcsRepositoryDetectionError",
    });
  }).pipe(Effect.provide(fixture)),
);

it.live("does not infer merge status across shallow or unrelated histories", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const dir = yield* fs.makeTempDirectoryScoped();
    const root = dir + "/original";
    yield* fs.makeDirectory(root);
    const id = ProjectId.make("graph");
    const run = (args: string[]) =>
      git.execute({
        cwd: root,
        operation: "graph.edge",
        args: ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
      });
    yield* run(["init", "-b", "main"]);
    yield* fs.writeFileString(root + "/old", "base");
    yield* run(["add", "."]);
    yield* run(["commit", "-m", "base"]);
    yield* run(["mv", "old", "renamed"]);
    yield* fs.writeFile(root + "/binary", new Uint8Array([0, 1, 2]));
    yield* run(["add", "."]);
    yield* run(["commit", "-m", "界".repeat(300)]);
    yield* run(["clone", "--no-local", "--depth=1", root, dir + "/shallow"]);
    const service = yield* inspector(dir, root, id);
    const input = { projectId: id, repository: root };
    const page = yield* service.graph(input);
    expect(page.remoteMain).toBeNull();
    expect(page.commits[0]?.subject).toBe("界".repeat(240));
    expect(page.commits[0]?.shortened).toBe(true);
    const detail = yield* service.graph({
      ...input,
      snapshot: page.snapshot,
      detail: { hash: page.head!, kind: "commit", parent: 0 },
    });
    expect(detail.detail?.patch).toContain("Binary files");
    expect(detail.detail?.patch).toContain("rename from old");
    const shallow = yield* inspector(dir, dir + "/shallow", id);
    const request = { projectId: id, repository: dir + "/shallow" };
    const limited = yield* shallow.graph(request);
    expect(limited.shallow).toBe(true);
    const edge = yield* shallow.graph({
      ...request,
      snapshot: limited.snapshot,
      detail: { hash: limited.head!, kind: "commit", parent: 0 },
    });
    expect(edge.detail).toMatchObject({ ahead: null, behind: null, base: null, patch: null });
    yield* run(["switch", "--orphan", "unrelated"]);
    yield* run(["commit", "--allow-empty", "-m", "unrelated"]);
    const compare = { ...input, baseline: "refs/heads/main" };
    const diverged = yield* service.graph(compare);
    const range = yield* service.graph({
      ...compare,
      snapshot: diverged.snapshot,
      detail: { hash: diverged.head!, kind: "range", parent: 0 },
    });
    expect(range.detail).toMatchObject({ ahead: null, behind: null, base: null, patch: null });
  }).pipe(Effect.provide(fixture)),
);

it.live("continues through large reference sets and subjects, preserving gitlink changes", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const dir = yield* fs.makeTempDirectoryScoped();
    const root = dir + "/project";
    yield* fs.makeDirectory(root);
    const run = (args: string[], stdin?: string) =>
      git
        .execute({
          cwd: root,
          operation: "graph.references",
          args: ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
          ...(stdin ? { stdin } : {}),
        })
        .pipe(Effect.map((r) => r.stdout.trim()));
    const projectId = ProjectId.make("project");
    const service = yield* inspector(dir, root, projectId);
    const input = { projectId, repository: root };
    yield* run(["init", "-b", "main"]);
    yield* run(["commit", "--allow-empty", "-m", "first"]);
    const first = yield* run(["rev-parse", "HEAD"]);
    yield* run(["update-index", "--add", "--cacheinfo", "160000", first, "lib"]);
    yield* run(["commit", "-m", "gitlink"]);
    const second = yield* run(["rev-parse", "HEAD"]);
    yield* run(["update-ref", "refs/remotes/origin/main", second]);
    yield* run(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    yield* run(["update-index", "--cacheinfo", "160000", second, "lib"]);
    const staged = yield* service.graph(input);
    const preview = yield* service.graph({
      ...input,
      snapshot: staged.snapshot,
      detail: { hash: second, kind: "staged", parent: 0 },
    });
    expect(preview.detail?.patch).toContain("+Subproject commit " + second);
    yield* run(["commit", "--quiet", "-F", "-"], "界".repeat(360000));
    const tip = yield* run(["rev-parse", "HEAD"]);
    yield* run(
      ["update-ref", "--stdin"],
      Array.from(
        { length: 3000 },
        (_, i) => "create refs/remotes/origin/work-" + i + " " + second + "\n",
      ).join(""),
    );
    const page = yield* service.graph(input);
    expect(page.commits).toHaveLength(1);
    expect(page.commits[0]).toMatchObject({
      hash: tip,
      parents: [second],
      shortened: true,
      subject: "界".repeat(240),
    });
    expect(page.next).toBe(1);
    expect(page.refs.some((r) => r.name === page.remoteMain)).toBe(true);
    const refs = [...page.refs];
    let next = page.nextRef;
    expect(next).not.toBeNull();
    while (next !== null) {
      const more = yield* service.graph({ ...input, snapshot: page.snapshot, refOffset: next });
      expect(more.commits).toHaveLength(0);
      expect(more.refs.length).toBeGreaterThan(0);
      refs.push(...more.refs);
      expect(more.nextRef ?? Infinity).toBeGreaterThan(next);
      next = more.nextRef;
    }
    expect(new Set(refs.map((r) => r.name)).size).toBe(3002);
    expect(refs).toHaveLength(3002);
    const focus = refs.at(-1)!.name;
    const focused = yield* service.graph({ ...input, focus });
    expect(focused.refs.some((r) => r.name === focus)).toBe(true);
    expect(focused.commits[0]?.hash).toBe(second);
    const older = yield* service.graph({ ...input, snapshot: page.snapshot, offset: 1 });
    expect(older.commits.map((c) => c.hash)).toEqual([second, first]);
    expect(older.refs.every((r) => r.hash === second)).toBe(true);
    expect(older.refs.length).toBeGreaterThan(0);
    for (const kind of ["commit", "range"] as const) {
      const view = yield* service.graph({
        ...input,
        snapshot: page.snapshot,
        detail: { kind, hash: tip, parent: 0 },
      });
      expect(view.detail).toMatchObject({ ahead: 1, behind: 0 });
      expect(view.detail?.patch).toContain("-Subproject commit " + first);
      expect(view.detail?.patch).toContain("+Subproject commit " + second);
    }
    yield* run(["update-ref", "refs/remotes/origin/work-999", first]);
    expect(
      yield* service.graph({ ...input, snapshot: page.snapshot, refOffset: 500 }).pipe(Effect.flip),
    ).toMatchObject({ _tag: "VcsRepositoryDetectionError" });
  }).pipe(Effect.provide(fixture)),
);

it.live(
  "previews one tree without invoking filters, refreshing the index or trusting hidden changes",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const dir = yield* fs.makeTempDirectoryScoped();
      const root = dir + "/repo";
      yield* fs.makeDirectory(root);
      const run = (...args: string[]) =>
        git
          .execute({
            operation: "storage.fixture",
            cwd: root,
            args: ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
          })
          .pipe(Effect.map((r) => r.stdout));
      yield* run("init", "-b", "main");
      yield* fs.writeFileString(root + "/app.ts", "source");
      yield* fs.writeFileString(root + "/.gitignore", "node_modules/\n");
      yield* run("add", ".");
      yield* run("commit", "-m", "first");
      const head = (yield* run("rev-parse", "HEAD")).trim();
      yield* run("update-ref", "refs/remotes/origin/main", head);
      yield* run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
      const projectId = ProjectId.make("storage");
      const service = yield* inspector(dir, root, projectId);
      const preview = () =>
        service
          .inspect(
            {
              projectId,
              repository: root,
              measure: { path: root, head, common: false, preview: true },
            },
            true,
          )
          .pipe(Effect.map((r) => r.space?.preview));
      const refs = yield* run("show-ref");
      expect(yield* preview()).toMatchObject({
        localChanges: false,
        ignored: false,
        included: true,
        baseline: "origin/main",
        lastActivity: null,
        idle: null,
      });
      for (const file of [
        "node_modules/a.js",
        "node_modules/.vite/deps/test.js",
        "dist/index.js",
        "backup/state.zip",
        "profile/data",
      ]) {
        yield* fs.makeDirectory(root + "/" + file.slice(0, file.lastIndexOf("/")), {
          recursive: true,
        });
        yield* fs.writeFileString(root + "/" + file, "data");
      }
      yield* fs.link(root + "/node_modules/a.js", dir + "/linked");
      yield* fs.link(root + "/node_modules/a.js", root + "/dist/alias");
      const info = yield* preview();
      expect(info).toMatchObject({ localChanges: true, ignored: true });
      const link = yield* fs.stat(dir + "/linked");
      const blocks = Number(Option.getOrThrow(link.blocks)) * 512;
      expect(info?.groups.linked).toBe(blocks);
      expect(info?.groups.dependencies).toBe(0);
      expect(info?.groups.archives).toBeGreaterThan(0);
      expect(info?.groups.cache).toBeGreaterThan(0);
      expect(info?.groups.build).toBeGreaterThan(0);
      for (const flag of ["assume-unchanged", "skip-worktree"]) {
        yield* run("update-index", "--" + flag, "app.ts");
        yield* fs.writeFileString(root + "/app.ts", "edited");
        expect((yield* preview())?.localChanges).toBeNull();
        yield* run("update-index", "--no-" + flag, "app.ts");
      }
      yield* run("config", "filter.test.clean", "echo called > filter-called; cat");
      yield* fs.writeFileString(root + "/.gitattributes", "*.ts filter=test\n");
      const index = yield* fs.readFile(root + "/.git/index");
      expect((yield* preview())?.localChanges).toBeNull();
      yield* run("config", "filter.unspecified.clean", "echo called > filter-called; cat");
      yield* fs.writeFileString(root + "/.gitattributes", "*.ts filter=unspecified\n");
      expect((yield* preview())?.localChanges).toBeNull();
      expect(yield* fs.exists(root + "/filter-called")).toBe(false);
      expect(yield* fs.readFile(root + "/.git/index")).toEqual(index);
      expect(yield* run("show-ref")).toBe(refs);
      expect(yield* fs.readFileString(root + "/app.ts")).toBe("edited");
      expect(yield* fs.readFileString(root + "/backup/state.zip")).toBe("data");
    }).pipe(Effect.provide(fixture)),
);

it.live("rechecks the selected task after scanning and protects changed or reassigned work", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const sql = yield* SqlClient.SqlClient;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const dir = yield* fs.makeTempDirectoryScoped();
    const root = dir + "/project";
    yield* fs.makeDirectory(root);
    yield* git.execute({ cwd: root, operation: "storage.fixture", args: ["init", "-b", "main"] });
    const projectId = ProjectId.make("project");
    const id = ThreadId.make("one");
    const time = "2026-01-01T00:00:00.000Z";
    yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
      VALUES (${id},${projectId},'one','codex','full-access','default',${time},${time},${JSON.stringify({ worktreePath: root })})`;
    const settled = DateTime.makeUnsafe(time);
    const idle = {
      ...liveThreadShell(id, { activeRunId: null }),
      projectId,
      worktreePath: root,
      branch: "main",
      status: "completed" as const,
      settledAt: settled,
    };
    let calls = 0;
    let next: ReturnType<typeof liveThreadShell> = idle;
    const service = yield* inspector(dir, root, projectId, () =>
      Effect.sync(() => (++calls % 2 ? idle : next)),
    );
    const input = { projectId, repository: root };
    const head = (yield* service.inspect(input, true)).trees[0]!.head;
    const preview = () =>
      service
        .inspect({ ...input, measure: { path: root, head, common: false, preview: true } }, true)
        .pipe(Effect.map((v) => v.space?.preview));
    expect(yield* preview()).toMatchObject({
      changed: false,
      idle: true,
      lastActivity: time,
      settledAt: time,
      explicit: true,
    });
    next = { ...idle, pendingBackgroundTasks: [{ taskId: "test", kind: "command" }] };
    expect(yield* preview()).toMatchObject({ changed: true, idle: false });
    next = {
      ...idle,
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("request"),
        kind: "command",
        createdAt: settled,
      },
    };
    expect(yield* preview()).toMatchObject({ changed: true, idle: false });
    next = { ...idle, latestUserMessageAt: yield* DateTime.now };
    expect(yield* preview()).toMatchObject({ changed: true, idle: false });
    next = { ...idle, projectId: ProjectId.make("other") };
    expect(yield* preview()).toMatchObject({
      changed: true,
      idle: null,
      lastActivity: null,
      explicit: false,
    });
    expect(calls).toBe(10);
  }).pipe(Effect.provide(fixture)),
);
