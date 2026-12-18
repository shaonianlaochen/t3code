import { page } from "vite-plus/test/browser";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type WorktreeInventoryInput,
  type WorktreeInventory,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import "../index.css";

const state = vi.hoisted(() => ({ requests: [] as WorktreeInventoryInput[], allowed: true }));
vi.mock("../state/session", () => ({ useEnvironmentScope: () => state.allowed }));
vi.mock("../state/entities", () => ({
  useServerConfigs: () =>
    new Map([["local", { environment: { capabilities: { worktreeInventory: true } } }]]),
}));
vi.mock("../state/review", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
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
  return {
    reviewEnvironment: {
      worktrees: ({ input }: { input: WorktreeInventoryInput }) => {
        state.requests.push(input);
        return input.measure ? measured : listed;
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
