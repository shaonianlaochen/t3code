import { page } from "vite-plus/test/browser";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type GitGraphInput,
  type GitGraphPage,
  type WorktreeInventoryInput,
  type WorktreeInventory,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import "../index.css";

const state = vi.hoisted(() => ({
  graph: [] as GitGraphInput[],
  requests: [] as WorktreeInventoryInput[],
  allowed: true,
}));
vi.mock("../state/session", () => ({ useEnvironmentScope: () => state.allowed }));
vi.mock("../state/entities", () => ({
  useServerConfigs: () =>
    new Map([
      [
        "preview",
        { environment: { capabilities: { worktreeInventory: true, storagePreview: true } } },
      ],
      [
        "second",
        { environment: { capabilities: { worktreeInventory: true, storagePreview: true } } },
      ],
      ["offline", { environment: { capabilities: { worktreeInventory: true, gitGraph: true } } }],
      ["local", { environment: { capabilities: { worktreeInventory: true, gitGraph: true } } }],
    ]),
}));
vi.mock("../state/review", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const Cause = await import("effect/Cause");
  const disconnected = Atom.make(AsyncResult.failure(Cause.fail(new Error("offline"))));
  const inventory: WorktreeInventory = {
    volume: { capacity: 16 * 1024 ** 3, available: 5 * 1024 ** 3, freeFiles: 2500 },
    trees: [
      {
        path: "/repo",
        branch: "main",
        main: true,
        head: "a".repeat(40),
        locked: false,
        prunable: false,
        accessible: true,
        protected: false,
        terminal: false,
        threads: [
          {
            id: ThreadId.make("task"),
            title: "Review storage",
            active: false,
            scheduled: false,
            archived: false,
          },
        ],
      },
      {
        path: "/linked",
        branch: null,
        main: false,
        head: "b".repeat(40),
        locked: true,
        prunable: false,
        accessible: true,
        protected: false,
        terminal: true,
        threads: [],
      },
    ],
    space: null,
    truncated: false,
    measuredAt: "2026-12-19T00:00:00Z",
  };
  const listed = Atom.make(AsyncResult.success(inventory));
  const measured = Atom.make(
    AsyncResult.success({
      ...inventory,
      volume: { capacity: 32 * 1024 ** 3, available: 17 * 1024 ** 3, freeFiles: 500 },
      trees: inventory.trees.map((tree) => ({
        ...tree,
        terminal: true,
        protected: true,
        threads: tree.threads.map((t) => ({ ...t, active: true })),
      })),
      space: { logical: 10240, allocated: 8192, shared: 4096, cache: null, incomplete: null },
    }),
  );
  const preview = Atom.make(
    AsyncResult.success({
      ...inventory,
      space: {
        logical: 10240,
        allocated: 8192,
        shared: 4096,
        cache: null,
        incomplete: null,
        preview: {
          groups: {
            source: 4096,
            dependencies: 0,
            build: 0,
            cache: 0,
            archives: 0,
            linked: 4096,
            other: 0,
          },
          lastActivity: null,
          settledAt: null,
          idle: null,
          pinned: false,
          explicit: false,
          taskFolder: false,
          changed: false,
          localChanges: true,
          ignored: true,
          baseline: null,
          baselineHead: null,
          included: null,
        },
      },
    }),
  );
  const graph: GitGraphPage = {
    snapshot: "test",
    measuredAt: inventory.measuredAt,
    head: "a".repeat(40),
    branch: "refs/heads/main",
    remoteMain: null,
    shallow: false,
    refs: [{ name: "refs/heads/main", hash: "a".repeat(40) }],
    commits: Array.from({ length: 100 }, (_, i) => ({
      hash: i === 0 ? "a".repeat(40) : String(i).padStart(40, "0"),
      time: 1700000000,
      subject: "Change " + i,
      parents: [String(i + 1).padStart(40, "0")],
      shortened: false,
    })),
    next: 100,
    nextRef: 1,
    detail: null,
  };
  const more = Atom.make(
    AsyncResult.success({
      ...graph,
      commits: [],
      refs: [{ name: "refs/heads/feature", hash: "b".repeat(40) }],
      nextRef: null,
    }),
  );
  const focused = Atom.make(
    AsyncResult.success({
      ...graph,
      refs: [...graph.refs, { name: "refs/heads/feature", hash: "b".repeat(40) }],
      commits: [
        { ...graph.commits[0]!, hash: "b".repeat(40), subject: "Unmerged", parents: [graph.head!] },
        ...graph.commits,
      ],
      nextRef: null,
    }),
  );
  const history = Atom.make(AsyncResult.success(graph));
  const older = Atom.make(
    AsyncResult.success({
      ...graph,
      commits: [{ ...graph.commits[0]!, hash: String(100).padStart(40, "0"), parents: [] }],
      next: null,
    }),
  );
  const patch = Atom.make(
    AsyncResult.success({
      ...graph,
      detail: { ahead: null, behind: null, base: null, patch: "+added", truncated: false },
    }),
  );
  return {
    reviewEnvironment: {
      graph: ({ input, environmentId }: { input: GitGraphInput; environmentId: string }) => {
        if (environmentId === "offline") return disconnected;
        state.graph.push(input);
        if (input.detail) return patch;
        if (input.refOffset) return more;
        if (input.focus === "refs/heads/feature") return focused;
        return input.offset ? older : history;
      },
      worktrees: ({ input }: { input: WorktreeInventoryInput }) => {
        state.requests.push(input);
        return input.measure?.preview ? preview : input.measure ? measured : listed;
      },
    },
  };
});

import { WorktreeInventoryButton } from "./WorktreeInventory";

const project = {
  title: "Sample",
  environmentId: EnvironmentId.make("local"),
  id: ProjectId.make("project"),
  workspaceRoot: "/repo",
};

it("opens a read-only worktree, follows its task link and measures only the selected tree", async () => {
  state.allowed = true;
  state.requests = [];
  await using screen = await render(<WorktreeInventoryButton project={project} />);
  await screen.getByRole("button", { name: "Inspect worktrees" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Detached HEAD")).toBeVisible();
  await dialog.getByRole("button", { name: /main/ }).click();
  await expect
    .element(dialog.getByRole("link", { name: "Review storage" }))
    .toHaveAttribute("href", "/local/task");
  expect(state.requests.some((request) => request.measure)).toBe(false);
  await dialog.getByRole("button", { name: "Measure files" }).click();
  await expect.element(dialog.getByText("8.00 KB")).toBeVisible();
  await expect.element(dialog.getByText("Unknown")).toBeVisible();
  await expect.element(dialog.getByText("Protected by another or unknown binding.")).toBeVisible();
  await expect
    .element(dialog.getByRole("status"))
    .toHaveTextContent("Selected volume · 17.0 GB free of 32.0 GB");
  const main = dialog.getByRole("button", { name: /main/ });
  await expect.element(main.getByText("Running")).toBeVisible();
  await expect.element(main.getByText("Terminal open")).toBeVisible();
  expect(state.requests.findLast((request) => request.measure)?.measure).toEqual({
    path: "/repo",
    head: "a".repeat(40),
    common: false,
  });
  await dialog.getByRole("button", { name: /Detached HEAD/ }).click();
  await expect.element(dialog.getByText("8.00 KB")).not.toBeInTheDocument();
  await expect
    .element(dialog.getByText("No linked threads in this project. External use is unknown."))
    .toBeVisible();
});

it("does not start a query without read permissions", async () => {
  state.allowed = false;
  state.requests = [];
  await using screen = await render(<WorktreeInventoryButton project={project} />);
  expect(screen.container.querySelector("button")).toBeNull();
  expect(state.requests).toEqual([]);
});

it("links the graph to the checkout and task while paging only visible history", async () => {
  state.allowed = true;
  state.graph = [];
  await using screen = await render(<WorktreeInventoryButton project={project} />);
  await screen.getByRole("button", { name: "Inspect worktrees" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Git graph" }).click();
  await expect.element(dialog.getByText("+added")).toBeVisible();
  await expect
    .element(dialog.getByRole("link", { name: "Review storage" }))
    .toHaveAttribute("href", "/local/task");
  await expect.element(dialog.getByRole("option", { name: /Change 0/ })).toBeVisible();
  expect(dialog.getByRole("option").all().length).toBeLessThan(100);
  await dialog.getByRole("button", { name: "Load older commits" }).click();
  expect(state.graph.some((r) => r.snapshot === "test" && r.offset === 100)).toBe(true);
  await dialog.getByRole("button", { name: "main", exact: true }).click();
  await dialog.getByRole("button", { name: "Show in graph" }).click();
  await expect.element(dialog.getByText("+added")).toBeVisible();
  expect(state.graph.some((r) => r.checkout === "/repo" && r.focus === "a".repeat(40))).toBe(true);
});

it("compares the focused tip instead of HEAD and keeps a picked commit across baseline changes", async () => {
  state.allowed = true;
  state.graph = [];
  await using screen = await render(<WorktreeInventoryButton project={project} />);
  await screen.getByRole("button", { name: "Inspect worktrees" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Git graph" }).click();
  await dialog.getByRole("button", { name: "Load more branches and tags" }).click();
  await dialog.getByRole("combobox", { name: "History" }).click();
  await page.getByRole("option", { name: "Local · feature" }).click();
  await expect.element(dialog.getByRole("heading", { name: "Unmerged" })).toBeVisible();
  await dialog.getByRole("combobox", { name: "Compare with" }).click();
  await page.getByRole("option", { name: "Local · main" }).click();
  await expect.element(dialog.getByText("Since common ancestor")).toBeVisible();
  expect(state.graph.findLast((r) => r.detail)?.detail).toMatchObject({
    hash: "b".repeat(40),
    kind: "range",
  });
  await dialog.getByRole("option", { name: /Change 0/ }).click();
  await dialog.getByRole("combobox", { name: "Compare with" }).click();
  await page.getByRole("option", { name: "Local · feature" }).click();
  await expect.element(dialog.getByRole("heading", { name: "Change 0" })).toBeVisible();
  expect(state.graph.findLast((r) => r.detail)?.detail).toMatchObject({
    hash: "a".repeat(40),
    kind: "commit",
  });
});

it("drops local history when the next environment cannot connect", async () => {
  state.allowed = true;
  await using screen = await render(<WorktreeInventoryButton project={project} />);
  await screen.getByRole("button", { name: "Inspect worktrees" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Git graph" }).click();
  await expect.element(dialog.getByText("+added")).toBeVisible();
  await dialog.getByRole("button", { name: "Load older commits" }).click();
  await screen.rerender(
    <WorktreeInventoryButton
      project={{ ...project, environmentId: EnvironmentId.make("offline") }}
    />,
  );
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("History changed, unavailable or too large. Refresh the graph.");
  await expect.element(dialog.getByText("+added")).not.toBeInTheDocument();
  await expect.element(dialog.getByRole("listbox")).not.toBeInTheDocument();
  await screen.rerender(<WorktreeInventoryButton project={project} />);
  await expect.element(dialog.getByText("+added")).toBeVisible();
});

it("keeps the retention draft in the current environment and discards it when closed", async () => {
  state.allowed = true;
  state.requests = [];
  const view = (id: string) => (
    <WorktreeInventoryButton project={{ ...project, environmentId: EnvironmentId.make(id) }} />
  );
  await using screen = await render(view("preview"));
  const trigger = screen.getByRole("button", { name: "Inspect worktrees" });
  const dialog = page.getByRole("dialog");
  const draft = dialog.getByRole("combobox", { name: "Project draft" });
  const measure = async () => {
    await dialog.getByRole("button", { name: /main/ }).click();
    await dialog.getByRole("button", { name: "Preview storage" }).click();
    await expect.element(draft).toHaveTextContent("Review after 14 days");
  };
  await trigger.click();
  await measure();
  expect(state.requests.findLast((r) => r.measure)?.measure).toMatchObject({
    path: "/repo",
    preview: true,
    common: false,
  });
  await dialog.getByText("Protection and retention").click();
  await expect.element(dialog.getByText("Local changes or unknown file status")).toBeVisible();
  await draft.click();
  await page.getByRole("option", { name: "Keep indefinitely" }).click();
  await expect.element(dialog.getByText(/Simulated savings · 0/)).toBeVisible();
  await screen.rerender(view("second"));
  await expect.element(draft).not.toBeInTheDocument();
  await measure();
  await draft.click();
  await page.getByRole("option", { name: "Review after 90 days" }).click();
  await expect.element(draft).toHaveTextContent("Review after 90 days");
  await dialog.getByRole("link", { name: "Review storage" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await trigger.click();
  await measure();
});
