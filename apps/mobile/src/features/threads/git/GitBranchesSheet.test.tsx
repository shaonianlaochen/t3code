import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type InputProps = {
  accessibilityLabel: string;
  value: string;
  onChangeText: (value: string) => void;
};
type ActionProps = { selected?: boolean; label: string; disabled: boolean; onPress: () => void };
const state = vi.hoisted(() => ({
  refName: null as string | null,
  preview: false,
  measurements: 0,
  repository: "" as string | undefined,
  refresh: vi.fn(),
  opened: vi.fn(),
  branch: null as string | null,
  inputs: new Map<string, InputProps>(),
  actions: new Map<string, ActionProps>(),
  worktrees: [] as Array<{ baseBranch: string; newBranch: string }>,
  focused: true,
  goBackCalls: 0,
  gitResult: Promise.resolve<object | null>(null),
}));

vi.mock("@react-navigation/native", () => ({
  useFocusEffect: () => {},
  useNavigation: () => ({
    goBack: () => state.goBackCalls++,
    isFocused: () => state.focused,
  }),
}));
vi.mock("../../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../../../components/ui/FitSheet", () => ({
  FitSheet: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));
vi.mock("../../../components/ui/FormSection", () => ({
  FormSection: ({ children }: { children: ReactNode }) => children,
  FormField: (props: InputProps) => {
    state.inputs.set(props.accessibilityLabel, props);
    return null;
  },
}));
vi.mock("../../../components/ui/ListSection", () => ({
  ListSection: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: (props: ActionProps) => {
    state.actions.set(props.label, props);
    return null;
  },
}));
vi.mock("react-native", () => ({ View: ({ children }: { children: ReactNode }) => children }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../state/entities", () => ({
  useEnvironmentServerConfig: () => ({
    environment: {
      capabilities: { worktreeInventory: true, gitGraph: true, storagePreview: state.preview },
    },
  }),
}));
vi.mock("../../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../thread-inspector-navigation", () => ({ useReturnToThread: () => state.opened }));
vi.mock("../../../state/review", () => ({
  reviewEnvironment: {
    graph: ({ input }: { input: { detail?: unknown } }) => (input.detail ? "detail" : "graph"),
    worktrees: ({ input }: { input: { measure?: { preview?: boolean }; repository?: string } }) => {
      state.repository = input.repository;
      if (input.measure) {
        state.measurements++;
        expect(input.measure.preview === true).toBe(state.preview);
        return "measured";
      }
      return "inventory";
    },
  },
}));
vi.mock("../../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) =>
    atom === null
      ? { data: null }
      : atom === "graph"
        ? {
            data: {
              snapshot: "sample",
              commits: [{ hash: "head", subject: "Latest change", parents: ["base"] }],
              refs: [],
              next: null,
            },
          }
        : atom === "detail"
          ? { data: { detail: { patch: "+line" } } }
          : atom === "status"
            ? { data: { isRepo: false } }
            : atom === "inventory" || atom === "measured"
              ? {
                  refresh: state.refresh,
                  data: {
                    measuredAt: "2026-12-19T00:00:00Z",
                    space:
                      state.preview && atom === "measured"
                        ? {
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
                          }
                        : null,
                    trees: [
                      {
                        branch: "feature/usage",
                        head: "head",
                        path: "/other",
                        accessible: true,
                        threads: [{ title: atom === "measured" ? "Task B" : "Task A", id: "task" }],
                      },
                    ],
                  },
                }
              : {
                  data: state.refName === null ? undefined : { refName: state.refName },
                },
}));
vi.mock("../../../state/use-thread-selection", () => ({
  useThreadSelection: () => ({
    selectedThreadProject: {
      id: "repo",
      workspaceRoot: "/project",
      trackedFolders: [{ path: "/repo" }],
    },
    selectedThread: { environmentId: "environment", projectId: "repo", branch: state.branch },
  }),
}));
vi.mock("../../../state/use-selected-thread-worktree", () => ({
  useSelectedThreadWorktree: () => ({
    selectedThreadCwd: "/repo",
    selectedThreadWorktreePath: null,
  }),
}));
vi.mock("../../../state/use-selected-thread-git-state", () => ({
  useSelectedThreadGitState: () => ({
    selectedThreadBranches: [{ name: "release/stable", worktreePath: null }],
    gitOperationLabel: null,
  }),
}));
vi.mock("../../../state/queries", () => ({
  usePaginatedBranches: () => ({ data: null, refs: [], isPending: false }),
}));
vi.mock("../../../state/use-selected-thread-git-actions", () => ({
  useSelectedThreadGitActions: () => ({
    canChangeThreadBranch: true,
    onCreateSelectedThreadBranch: () => state.gitResult,
    onCheckoutSelectedThreadBranch: () => state.gitResult,
    onCreateSelectedThreadWorktree: (input: { baseBranch: string; newBranch: string }) => {
      state.worktrees.push(input);
      return state.gitResult;
    },
  }),
}));
vi.mock("../../../state/vcs", () => ({
  vcsEnvironment: { branch: () => "branch", status: () => "status" },
}));
vi.mock("./gitSheetComponents", () => ({
  SheetActionButton: (props: ActionProps) => {
    state.actions.set(props.label, props);
    return null;
  },
}));

vi.mock("../../../components/ui/Dialog", () => ({}));
vi.mock("../../../native/useOpenPullRequest", () => ({ useOpenPullRequest: () => vi.fn() }));
vi.mock("../../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("../../../native/NativeScrollViewMarker", () => ({
  NativeScrollView: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../../components/ui/ListRow", () => ({
  ListRow: (props: ActionProps) => {
    state.actions.set(props.label, props);
    return null;
  },
}));
vi.mock("../../../components/ui/listMetrics", () => ({ groupedListInsets: () => ({}) }));
vi.mock("../../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../components/ui/SheetPane", () => ({
  SheetPane: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../layout/workspace-inspector-sheet", async () => ({
  InspectorSheetContext: (await import("react")).createContext(null),
}));
vi.mock("../../../state/filesystem", () => ({ filesystemEnvironment: {} }));
vi.mock("../../../state/thread-repository-pins", () => ({ useThreadRepositoryPins: () => [] }));
vi.mock("./ThreadRepositoryRows", () => ({ ThreadRepositoryRows: () => null }));
vi.mock("../LinkedPullRequestList", () => ({ useLinkedPullRequestLines: () => [] }));
vi.mock("../useLinkedPullRequestActions", () => ({
  useLinkedPullRequestActions: () => ({ canLink: false }),
}));
import { GitOverviewSheet } from "./GitOverviewSheet";
import { GitBranchesSheet } from "./GitBranchesSheet";

function setup(
  branch: string | null = null,
  Sheet: typeof GitBranchesSheet | typeof GitOverviewSheet = GitBranchesSheet,
) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  state.refresh.mockClear();
  state.preview = false;
  state.measurements = 0;
  state.refName = null;
  state.branch = branch;
  state.inputs.clear();
  state.actions.clear();
  state.worktrees = [];
  state.gitResult = Promise.resolve(null);
  state.focused = true;
  state.goBackCalls = 0;
  const root = createRoot(document.createElement("div"));
  const render = () =>
    act(() => {
      root.render(
        <Sheet route={{ params: { environmentId: "environment", threadId: "thread" } }} />,
      );
    });
  render();
  return {
    render,
    press(label: string) {
      act(() => state.actions.get(label)!.onPress());
    },
    edit(label: string, value: string) {
      act(() => state.inputs.get(label)!.onChangeText(value));
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
    },
  };
}

it.each([null, "stale-branch"])(
  "uses the loaded checkout branch when thread metadata is %s",
  (branch) => {
    using screen = setup(branch);
    screen.edit("Worktree branch name", "feature/new-worktree");
    state.refName = "release/stable";
    screen.render();
    screen.press("Create worktree");
    expect(state.worktrees).toEqual([
      { baseBranch: "release/stable", newBranch: "feature/new-worktree" },
    ]);
  },
);

it.each(["custom-base", ""])("preserves an edited base %j when status arrives", (base) => {
  using screen = setup();
  screen.edit("Worktree base branch", base);
  screen.edit("Worktree branch name", "feature/new-worktree");
  state.refName = "release/stable";
  screen.render();
  expect(state.inputs.get("Worktree base branch")!.value).toBe(base);
  expect(state.actions.get("Create worktree")!.disabled).toBe(base === "");
  screen.press("Create worktree");
  expect(state.worktrees).toEqual(
    base === "" ? [] : [{ baseBranch: base, newBranch: "feature/new-worktree" }],
  );
});

it.each(["Create worktree", "Create & checkout", "release/stable"])(
  "does not navigate back when %s finishes after the sheet lost focus",
  async (action) => {
    using screen = setup();
    const gitResult = Promise.withResolvers<object>();
    state.gitResult = gitResult.promise;
    screen.edit("New branch name", "feature/new-branch");
    screen.edit("Worktree branch name", "feature/new-worktree");
    screen.press(action);
    state.focused = false;

    await act(async () => {
      gitResult.resolve({ refName: "feature/ready" });
      await gitResult.promise;
    });
    expect(state.goBackCalls).toBe(0);
  },
);

it("reads worktree details only on demand and opens the linked task in its environment", () => {
  using screen = setup();
  screen.press("Inspect worktrees");
  screen.press("/repo");
  expect(state.repository).toBe("/repo");
  screen.press("feature/usage");
  expect(state.measurements).toBe(0);
  screen.press("Measure files");
  expect(state.measurements).toBeGreaterThan(0);
  expect(state.repository).toBe("/repo");
  screen.press("Task B");
  screen.press("/repo");
  screen.press("feature/usage");
  expect(state.refresh).toHaveBeenCalledOnce();
  screen.press("/project");
  expect(state.repository).toBe("/project");
  expect(state.opened).toHaveBeenCalledWith({ environmentId: "environment", threadId: "task" });
  expect(state.worktrees).toEqual([]);
});

it("opens the inspector from a plain project without enabling branch writes", () => {
  using screen = setup(null, GitOverviewSheet);
  expect(state.actions.get("Branches & worktrees")?.disabled).toBe(true);
  screen.press("Inspect worktrees");
  expect(state.repository).toBe("/repo");
  screen.press("feature/usage");
  screen.press("Measure files");
  expect(state.actions.has("Task B")).toBe(true);
  expect(state.worktrees).toEqual([]);
});

it("returns from commit history to the worktree and its linked thread", () => {
  using screen = setup();
  screen.press("Inspect worktrees");
  screen.press("/repo");
  screen.press("feature/usage");
  screen.press("Show in graph");
  screen.press("Latest change");
  screen.press("/other");
  expect(state.refresh).toHaveBeenCalledOnce();
  screen.press("Task A");
  expect(state.opened).toHaveBeenCalledWith({ environmentId: "environment", threadId: "task" });
  expect(state.worktrees).toHaveLength(0);
});

it("reveals storage only on request and resets the local simulation when hidden", () => {
  using screen = setup();
  state.preview = true;
  screen.render();
  const show = () => {
    screen.press("Inspect worktrees");
    screen.press("feature/usage");
    screen.press("Preview storage");
    screen.press("Protection and retention");
    expect(state.actions.get("Review after 14 days")?.selected).toBe(true);
  };
  expect(state.measurements).toBe(0);
  show();
  screen.press("Keep indefinitely");
  expect(state.actions.get("Keep indefinitely")?.selected).toBe(true);
  screen.press("Hide worktrees");
  show();
  expect(state.actions.get("Keep indefinitely")?.selected).toBe(false);
  expect(state.worktrees).toEqual([]);
  expect(state.refresh).not.toHaveBeenCalled();
});
