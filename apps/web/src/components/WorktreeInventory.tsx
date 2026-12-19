import { Link } from "@tanstack/react-router";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type OrchestrationProjectShell,
  type WorktreeInventory as Inventory,
  type WorktreeInventoryInput,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderGit2Icon,
  GitBranchIcon,
  RefreshCwIcon,
} from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { formatBytes } from "../lib/formatBytes";
import { useServerConfigs } from "../state/entities";
import { useEnvironmentQuery, type EnvironmentQueryView } from "../state/query";
import { reviewEnvironment } from "../state/review";
import { useEnvironmentScope } from "../state/session";
import { buildThreadRouteParams } from "../threadRoutes";
import { StoragePreview } from "./StoragePreview";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";

const GitGraph = lazy(async () => ({ default: (await import("./gitGraph/GitGraph")).GitGraph }));

type Tree = Inventory["trees"][number];
type Project = Pick<
  OrchestrationProjectShell,
  "id" | "title" | "workspaceRoot" | "trackedFolders"
> & { environmentId: EnvironmentId };
type Target = { environmentId: EnvironmentId; input: WorktreeInventoryInput };

function SpaceDetails({
  tree,
  query,
  common,
  setCommon,
  preview,
}: {
  preview: boolean;
  tree: Tree;
  query: EnvironmentQueryView<Inventory>;
  common: boolean | null;
  setCommon: (common: boolean | null) => void;
}) {
  const gt = useGT();
  const space = query.data?.space;
  const show = (bytes: number | null) => (bytes === null ? gt("Unknown") : formatBytes(bytes));
  const reasons = {
    nested: gt("Nested repository skipped"),
    inaccessible: gt("Some files could not be read"),
    volume: gt("Other volume skipped"),
    limit: gt("Scan limit reached"),
    timeout: gt("Scan timed out"),
    changed: gt("Files changed during the scan"),
  };
  if (!tree.accessible) return <p>{gt("This checkout is unavailable.")}</p>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={query.isPending}
          onClick={() => (common === false ? query.refresh() : setCommon(false))}
        >
          {preview ? gt("Preview storage") : gt("Measure files")}
        </Button>
        {tree.main && (
          <Button
            variant="ghost"
            size="sm"
            disabled={query.isPending}
            onClick={() => (common === true ? query.refresh() : setCommon(true))}
          >
            {gt("Shared Git objects")}
          </Button>
        )}
        {query.isPending && (
          <Button variant="ghost" size="sm" onClick={() => setCommon(null)}>
            {gt("Cancel")}
          </Button>
        )}
      </div>
      <div aria-live="polite">
        {query.isPending
          ? gt("Measuring…")
          : query.error
            ? gt("Measurement unavailable. Refresh the worktree list.")
            : space && (
                <>
                  <div className="flex flex-wrap justify-between gap-2 text-muted-foreground">
                    <span>{common ? gt("Shared Git objects") : gt("Worktree files")}</span>
                    <time dateTime={query.data?.measuredAt}>
                      {new Date(query.data?.measuredAt ?? query.dataUpdatedAt).toLocaleTimeString()}
                    </time>
                  </div>
                  {space.incomplete && (
                    <p>{gt("Partial result · {reason}", { reason: reasons[space.incomplete] })}</p>
                  )}
                  {space.allocated !== null && space.allocated > 0 && space.shared !== null && (
                    <div
                      className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted-foreground/20"
                      aria-hidden="true"
                    >
                      <div
                        className="h-full bg-primary"
                        style={{
                          width: Math.min(100, (space.shared / space.allocated) * 100) + "%",
                        }}
                      />
                    </div>
                  )}
                  <dl className="mt-2 grid grid-cols-2 gap-3 tabular-nums sm:grid-cols-4">
                    {[
                      [gt("Logical size"), show(space.logical)],
                      [gt("On disk"), show(space.allocated)],
                      [gt("Shared"), show(space.shared)],
                      [
                        space.preview ? gt("Vite cache subset") : gt("Est. reclaimable"),
                        show(space.cache),
                      ],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <dt className="text-muted-foreground">{label}</dt>
                        <dd className="font-semibold text-sm text-foreground">{value}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-2 text-muted-foreground">
                    {common
                      ? gt("Counted once for the repository.")
                      : space.preview
                        ? gt(
                            "The Vite subset only counts ignored single-link cache files. Savings are unverified.",
                          )
                        : gt(
                            "Known external hard links are included in disk usage. Only ignored Vite cache files count toward the estimate.",
                          )}
                  </p>
                  {!common && !space.preview && space.cache === null && (
                    <p className="text-muted-foreground">
                      {gt("Protected or insufficient information to estimate.")}
                    </p>
                  )}
                </>
              )}
      </div>
    </div>
  );
}

function InventoryList({
  target,
  currentPath,
  graph,
  onGraph,
  days,
  setDays,
  onOpen,
}: {
  target: Target;
  days: number | null;
  setDays: (days: number | null) => void;
  currentPath: string;
  graph: string | null;
  onGraph: ((focus: string | null) => void) | null;
  onOpen: () => void;
}) {
  const gt = useGT();
  const supportsPreview = useServerConfigs().get(target.environmentId)?.environment.capabilities
    .storagePreview;
  const [expanded, setExpanded] = useState<string | null>(null);
  const [measure, setMeasure] = useState<WorktreeInventoryInput["measure"]>();
  const details = useEnvironmentQuery(
    measure
      ? reviewEnvironment.worktrees({
          environmentId: target.environmentId,
          input: { ...target.input, measure },
        })
      : null,
  );
  const {
    data: list,
    error,
    isPending,
    refresh,
  } = useEnvironmentQuery(reviewEnvironment.worktrees(target));
  const measured = measure && !details.error && !details.isPending ? details.data : null;
  const data = measured ?? list;
  const volume = data?.volume;
  const checkout = data?.trees.find((t) => t.path === (graph || currentPath) && t.accessible);
  if (graph !== null && onGraph && data && !error)
    return (
      <Suspense fallback={<p>{gt("Loading…")}</p>}>
        <GitGraph
          target={{
            ...target,
            input: {
              projectId: target.input.projectId,
              ...(target.input.repository ? { repository: target.input.repository } : {}),
              ...(checkout ? { checkout: checkout.path } : {}),
              ...(graph && checkout ? { focus: checkout.head } : {}),
            },
          }}
          onRefresh={refresh}
          trees={data.trees}
          currentPath={currentPath}
          onOpen={onOpen}
          onTree={(path) => {
            onGraph(null);
            setMeasure(undefined);
            setExpanded(path);
            refresh();
          }}
        />
      </Suspense>
    );
  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        {onGraph && data && !error && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setMeasure(undefined);
              onGraph("");
              refresh();
            }}
          >
            <GitBranchIcon />
            {gt("Git graph")}
          </Button>
        )}
        <span role="status">
          {measured ? gt("Selected volume") : gt("Repository volume")} ·{" "}
          {isPending
            ? gt("Loading…")
            : error
              ? gt("Cannot read worktrees for this repository.")
              : volume
                ? gt("{free} free of {total}", {
                    free: formatBytes(volume.available),
                    total: formatBytes(volume.capacity),
                  })
                : gt("Disk capacity unavailable")}
        </span>
        {volume?.freeFiles != null && (
          <span>{gt("{count} free inodes", { count: volume.freeFiles.toLocaleString() })}</span>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={gt("Refresh worktrees")}
          disabled={isPending}
          onClick={() => {
            setMeasure(undefined);
            setExpanded(null);
            refresh();
          }}
        >
          <RefreshCwIcon />
        </Button>
      </div>
      {data && !error && !isPending && (
        <>
          {data.truncated && <p>{gt("Showing a partial worktree or thread list.")}</p>}
          {data.trees.length === 0 && <p>{gt("No worktrees found.")}</p>}
          <div className="divide-y divide-border">
            {data.trees.map((tree) => {
              const selected = tree.path === expanded;
              const busy = tree.threads.some((t) => t.active);
              return (
                <div key={tree.path}>
                  <button
                    type="button"
                    aria-expanded={selected}
                    onClick={() => {
                      if (measure) refresh();
                      setMeasure(undefined);
                      setExpanded(selected ? null : tree.path);
                    }}
                    className="flex w-full items-center gap-2 rounded-md py-3 text-left hover:bg-muted/50 focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {selected ? (
                      <ChevronDownIcon className="size-4 shrink-0" />
                    ) : (
                      <ChevronRightIcon className="size-4 shrink-0" />
                    )}
                    <GitBranchIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span
                        className={
                          selected
                            ? "block wrap-anywhere font-medium"
                            : "block truncate font-medium"
                        }
                      >
                        {tree.branch ?? gt("Detached HEAD")}
                      </span>
                      <span
                        className={
                          selected
                            ? "block wrap-anywhere text-xs text-muted-foreground"
                            : "block truncate text-xs text-muted-foreground"
                        }
                      >
                        {tree.path}
                      </span>
                    </span>
                    <span className="flex max-w-1/2 flex-wrap justify-end gap-1 text-xs text-muted-foreground">
                      {tree.path === currentPath && (
                        <span className="text-foreground">{gt("Current")}</span>
                      )}
                      <span className="empty:hidden">{tree.main && gt("Main checkout")}</span>
                      <span className="empty:hidden">{tree.locked && gt("Locked")}</span>
                      <span className="empty:hidden">
                        {tree.prunable ? gt("Prunable") : !tree.accessible && gt("Unavailable")}
                      </span>
                      <span className="empty:hidden">{busy && gt("Running")}</span>
                      <span className="empty:hidden">{tree.terminal && gt("Terminal open")}</span>
                      {gt("{count, plural, one {# thread} other {# threads}}", {
                        count: tree.threads.length,
                      })}
                    </span>
                  </button>
                  {selected && (
                    <div className="space-y-3 rounded-lg bg-muted/40 p-3 text-xs">
                      <div className="font-mono text-muted-foreground">
                        {tree.head.slice(0, 12)}
                      </div>
                      {tree.threads.length === 0 ? (
                        <p>{gt("No linked threads in this project. External use is unknown.")}</p>
                      ) : (
                        <ul className="space-y-1">
                          {tree.threads.map((thread) => (
                            <li key={thread.id} className="flex items-center gap-2">
                              <Link
                                className="truncate font-medium text-primary underline underline-offset-2"
                                to="/$environmentId/$threadId"
                                params={buildThreadRouteParams({
                                  environmentId: target.environmentId,
                                  threadId: thread.id,
                                })}
                                onClick={onOpen}
                              >
                                {thread.title}
                              </Link>
                              <span className="empty:hidden">
                                {thread.archived && gt("Archived")}
                              </span>
                              <span className="empty:hidden">{thread.active && gt("Running")}</span>
                              <span className="empty:hidden">
                                {thread.scheduled && gt("Scheduled")}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {tree.protected && <p>{gt("Protected by another or unknown binding.")}</p>}
                      {onGraph && tree.accessible && tree.head && !/^0+$/.test(tree.head) && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setMeasure(undefined);
                            onGraph(tree.path);
                            refresh();
                          }}
                        >
                          <GitBranchIcon />
                          {gt("Show in graph")}
                        </Button>
                      )}
                      <SpaceDetails
                        preview={!!supportsPreview}
                        tree={tree}
                        query={details}
                        common={measure?.common ?? null}
                        setCommon={(common) =>
                          setMeasure(
                            common === null
                              ? undefined
                              : {
                                  path: tree.path,
                                  head: tree.head,
                                  common,
                                  ...(!common && supportsPreview ? { preview: true } : {}),
                                },
                          )
                        }
                      />
                      {measured?.space?.preview && (
                        <StoragePreview
                          inventory={measured}
                          tree={tree}
                          evidence={measured.space.preview}
                          environmentId={target.environmentId}
                          projectId={target.input.projectId}
                          days={days}
                          setDays={setDays}
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

export function WorktreeInventoryButton({
  project,
  currentPath,
  compact = false,
}: {
  project: Project;
  currentPath?: string | null;
  compact?: boolean;
}) {
  const gt = useGT();
  const scope = JSON.stringify([project.environmentId, project.id]);
  const [draft, setDraft] = useState<{ scope: string; days: number | null } | null>(null);
  const [graph, setGraph] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);
  const roots = [
    project.workspaceRoot,
    ...(project.trackedFolders ?? []).map((folder) => folder.path),
  ];
  const repository = choice && roots.includes(choice) ? choice : project.workspaceRoot;
  const environmentId = project.environmentId;
  const capabilities = useServerConfigs().get(environmentId)?.environment.capabilities;
  const supported = capabilities?.worktreeInventory;
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canList = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  if (!supported || !canRead || !canList) return null;
  const label = gt("Inspect worktrees");
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (value) setGraph(null);
        setDraft(null);
      }}
    >
      <DialogTrigger
        render={
          <Button
            variant={compact ? "ghost" : "outline"}
            size={compact ? "icon-xs" : "sm"}
            aria-label={label}
          />
        }
      >
        <FolderGit2Icon />
        {!compact && label}
      </DialogTrigger>
      <DialogPopup
        variant={graph !== null ? "solid" : "default"}
        className={graph !== null ? "max-w-5xl" : undefined}
      >
        <DialogHeader>
          <DialogTitle>
            {graph !== null
              ? gt("Git graph · {project}", { project: project.title })
              : gt("Worktrees · {project}", { project: project.title })}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {roots.length > 1 && (
            <Select
              value={repository}
              onValueChange={(value) => {
                setChoice(value);
                if (graph !== null) setGraph("");
              }}
            >
              <SelectTrigger aria-label={gt("Repository")}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {roots.map((root) => (
                  <SelectItem key={root} value={root}>
                    {root}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          )}
          {open && (
            <InventoryList
              key={JSON.stringify([environmentId, project.id, repository])}
              days={draft?.scope === scope ? draft.days : 14}
              setDays={(days) => setDraft({ scope, days })}
              target={{ environmentId, input: { projectId: project.id, repository } }}
              currentPath={currentPath ?? repository}
              graph={graph}
              onGraph={capabilities?.gitGraph ? setGraph : null}
              onOpen={() => {
                setDraft(null);
                setOpen(false);
              }}
            />
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
