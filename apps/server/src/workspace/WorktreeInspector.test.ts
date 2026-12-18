import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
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
      });
    }).pipe(Effect.provide(NodeServices.layer)),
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
        ["three", "project", other],
        ["private", "different", other],
      ] as const) {
        yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
      VALUES (${id},${project},${id},'codex','full-access','default','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z',${JSON.stringify({ worktreePath: checkout })})`;
      }
      const layer = Inspector.layer.pipe(
        Layer.provide(
          Layer.mock(TerminalManager.TerminalManager)({ listMetadata: Effect.succeed([]) }),
        ),
        Layer.provide(
          Layer.mock(ProjectStore.ProjectStoreV2)({
            getShell: () =>
              Effect.succeed(
                Option.some({
                  id: projectId,
                  title: "Project",
                  workspaceRoot: root,
                  defaultModelSelection: null,
                  scripts: [],
                  createdAt: "2026-01-01T00:00:00.000Z",
                  updatedAt: "2026-01-01T00:00:00.000Z",
                }),
              ),
          }),
        ),
      );
      const service = yield* Inspector.WorktreeInspector.pipe(Effect.provide(layer));
      const list = yield* service.inspect({ projectId }, false);
      expect(list.space).toBeNull();
      expect(list.trees).toMatchObject([
        { main: true, threads: [{ title: "one" }], terminal: null },
        { locked: true, branch: null, terminal: null },
      ]);
      expect(list.trees[1]?.threads.map((thread) => thread.id).sort()).toEqual(["three", "two"]);
      const measure = { path: root, head: list.trees[0]!.head, common: false };
      const measured = yield* service.inspect({ projectId, measure }, true);
      expect(measured.space).toMatchObject({ logical: 19, shared: 0, incomplete: null });
      expect(measured.space?.cache === null || Number(measured.space?.cache) > 0).toBe(true);
      const objects = yield* service.inspect(
        { projectId, measure: { ...measure, common: true } },
        true,
      );
      expect(objects.space?.shared).toBe(objects.space?.allocated);
      expect(objects.space?.cache).toBeNull();
      for (const bad of [
        { ...measure, path: dir },
        { ...measure, head: "stale" },
      ]) {
        expect(
          yield* service.inspect({ projectId, measure: bad }, true).pipe(Effect.flip),
        ).toMatchObject({ _tag: "VcsRepositoryDetectionError" });
      }
      expect((yield* run(["show-ref"])).stdout).toEqual(before);
      expect(yield* fs.readFileString(root + "/node_modules/.vite/deps/test.js")).toBe("hello");
    }).pipe(Effect.provide(fixture)),
);
