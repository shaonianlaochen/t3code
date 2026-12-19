import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ThreadId,
  type StoragePreview,
  type WorktreeInventory,
} from "@t3tools/contracts";
import { it, expect } from "vite-plus/test";
import { previewRetention } from "./storagePreview.ts";

const projectId = ProjectId.make("fixture");
const tree = {
  path: "/repo/topic",
  head: "a".repeat(40),
  branch: "topic",
  accessible: true,
  locked: false,
  protected: false,
  prunable: false,
  main: false,
  terminal: false,
  threads: [
    { id: ThreadId.make("t"), title: "Task", active: false, archived: false, scheduled: false },
  ],
};
const evidence: StoragePreview = {
  changed: false,
  localChanges: false,
  ignored: false,
  included: true,
  baseline: "origin/main",
  baselineHead: tree.head,
  groups: { source: 12, dependencies: 0, build: 0, cache: 0, archives: 0, linked: 0, other: 0 },
  pinned: false,
  idle: true,
  explicit: true,
  taskFolder: false,
  lastActivity: "2026-01-11T00:00:00Z",
  settledAt: "2026-01-05T00:00:00Z",
};
const inventory: WorktreeInventory = {
  measuredAt: "2026-02-01T00:00:00Z",
  trees: [tree],
  volume: null,
  truncated: false,
  space: { logical: 12, allocated: 12, shared: 0, cache: 0, incomplete: null, preview: evidence },
};
const config = {
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    projectSettingsOverrides: {
      [projectId]: {
        worktreeCleanup: {
          mode: "custom" as const,
          rules: {
            worktreeAfterDays: 2,
            worktreeSettledAfterDays: null,
            worktreeKeepWhen: "tracked-changes" as const,
            worktreeOnMerge: false,
            worktreeUnchanged: true,
            worktreeOnDelete: false,
          },
        },
      },
    },
  },
};
it("separates draft age from active policy and never treats a possible match as permission", () => {
  const before = JSON.stringify({ inventory, config });
  const simulate = (days: number | null, patch: Partial<StoragePreview> = {}) =>
    previewRetention(inventory, tree, { ...evidence, ...patch }, config, projectId, days);
  expect(simulate(14)).toMatchObject({
    review: true,
    elapsedDays: 21,
    source: "Project override",
    savings: null,
  });
  expect(simulate(30)).toMatchObject({ review: false, timing: "Review in 9 days", savings: 0 });
  expect(simulate(null)).toMatchObject({ review: false, savings: 0 });
  for (const patch of [
    { localChanges: true },
    { localChanges: null },
    { ignored: true },
    { included: false },
    { included: null },
    { pinned: true },
    { idle: false },
    { idle: null },
    { changed: true },
    { lastActivity: null },
    { settledAt: null },
    { taskFolder: true },
    { explicit: false },
  ]) {
    expect(simulate(14, patch).review).toBe(false);
  }
  expect(simulate(14, { taskFolder: true }).possible).not.toContain("No commits ahead");
  expect(simulate(14, { localChanges: true }).possible).toContain("Inactive");
  expect(JSON.stringify({ inventory, config })).toBe(before);
});
it("protects shared, production, active and unknown owners regardless of the draft", () => {
  for (const change of [
    { main: true },
    { path: "/production/app" },
    { path: "/repo/atlas-harness-work" },
    { branch: "stage" },
    { locked: true },
    { terminal: null },
    { terminal: true },
    { protected: true },
    { threads: [] },
    { threads: [{ ...tree.threads[0]!, active: true }] },
    { threads: [{ ...tree.threads[0]!, scheduled: true }] },
  ]) {
    expect(
      previewRetention(inventory, { ...tree, ...change }, evidence, config, projectId, 14).review,
    ).toBe(false);
  }
  expect(
    previewRetention(
      inventory,
      tree,
      evidence,
      { ...config, managedPolicy: { organization: "test", lockedSettings: ["worktreeCleanup"] } },
      projectId,
      14,
    ).review,
  ).toBe(false);
  expect(
    previewRetention(inventory, tree, evidence, config, ProjectId.make("other"), 14).source,
  ).toBe("Inherited from environment");
});

it("does not infer zero savings from a partial scan of empty files", () => {
  const preview = (incomplete: "nested" | null) =>
    previewRetention(
      { ...inventory, space: { logical: 0, allocated: 0, shared: null, cache: null, incomplete } },
      tree,
      evidence,
      config,
      projectId,
      14,
    );
  expect(preview("nested")).toMatchObject({ review: false, savings: null });
  expect(preview(null).savings).toBe(0);
});
