import { LegendList, type LegendListRef } from "@legendapp/list/react";
import type { GitGraphPage, GraphCommit, WorktreeInventory } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react";
import { ArrowLeftIcon, NetworkIcon, RefreshCwIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useEnvironmentQuery } from "../../state/query";
import { reviewEnvironment } from "../../state/review";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Choice, shortRef, type GraphTarget } from "./GraphChoice";
import { layoutHistory, type Edge } from "./layout";
import { GraphDetails } from "./GraphDetails";

type Props = {
  target: GraphTarget;
  trees: WorktreeInventory["trees"];
  currentPath: string;
  onTree: (path: string | null) => void;
  onOpen: () => void;
  onRefresh: () => void;
};
function Track({
  layout,
  index,
  current,
  merge,
}: {
  layout: ReturnType<typeof layoutHistory>;
  index: number;
  current: boolean;
  merge: boolean;
}) {
  const row = layout.rows[index]!;
  const step = Math.min(16, 120 / Math.max(layout.width, 1));
  const x = (lane: number) => 12 + lane * step;
  const lines = (edges: Edge[], top: number) =>
    edges.map(({ from, to, color }) => (
      <path
        key={[from, to, color].join("-")}
        stroke={color === 0 ? "currentColor" : "var(--muted-foreground)"}
        strokeWidth="1.7"
        fill="none"
        d={`M ${x(from)} ${top} C ${x(from)} ${top + 27} ${x(to)} ${top + 21} ${x(to)} ${top + 48}`}
      />
    ));
  return (
    <svg
      width={Math.max(44, x(layout.width) + 4)}
      height="48"
      className="shrink-0 overflow-hidden text-primary"
      aria-hidden="true"
    >
      {lines(row.edges, -24)}
      {lines(layout.rows[index + 1]?.edges ?? layout.tail, 24)}
      {current && <circle cx={x(row.lane)} cy="24" r="9" fill="currentColor" opacity=".18" />}
      <circle
        cx={x(row.lane)}
        cy="24"
        r={current || merge ? 5 : 3.5}
        strokeWidth="2"
        stroke={row.color === 0 ? "currentColor" : "var(--muted-foreground)"}
        fill={
          merge ? "var(--background)" : row.color === 0 ? "currentColor" : "var(--muted-foreground)"
        }
      />
    </svg>
  );
}

export function GitGraph(props: Props) {
  const [focus, setFocus] = useState(props.target.input.focus ?? "");
  const [baseline, setBaseline] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [localMain, setLocalMain] = useState("");
  const [production, setProduction] = useState("");
  return (
    <History
      {...props}
      key={JSON.stringify([focus, version])}
      baseline={baseline}
      setBaseline={setBaseline}
      focus={focus}
      setFocus={setFocus}
      localMain={localMain}
      setLocalMain={setLocalMain}
      production={production}
      setProduction={setProduction}
      refresh={() => {
        props.onRefresh();
        setBaseline(null);
        setFocus("");
        setVersion(version + 1);
      }}
    />
  );
}

function History({
  target,
  trees,
  onTree,
  onOpen,
  currentPath,
  focus,
  setFocus,
  baseline,
  setBaseline,
  localMain,
  setLocalMain,
  production,
  setProduction,
  refresh,
}: Props & {
  baseline: string | null;
  setBaseline: (value: string | null) => void;
  focus: string;
  setFocus: (value: string) => void;
  localMain: string;
  setLocalMain: (value: string) => void;
  production: string;
  setProduction: (value: string) => void;
  refresh: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [pages, setPages] = useState<GitGraphPage[]>([]);
  const [selection, setSelection] = useState<string | null>(null);
  const [initialBase] = useState(baseline);
  const [refPages, setRefPages] = useState<GitGraphPage[]>([]);
  const list = useRef<LegendListRef>(null);
  const first = pages[0];
  const offset = pages.at(-1)?.next ?? 0;
  const input = {
    projectId: target.input.projectId,
    ...(target.input.repository ? { repository: target.input.repository } : {}),
    ...(target.input.checkout ? { checkout: target.input.checkout } : {}),
    ...(focus ? { focus } : {}),
    ...(initialBase ? { baseline: initialBase } : {}),
  };
  const query = useEnvironmentQuery(
    reviewEnvironment.graph({
      environmentId: target.environmentId,
      input: { ...input, ...(first ? { offset, snapshot: first.snapshot } : {}) },
    }),
  );
  const current = query.error || query.isPending ? null : query.data;
  const initial = first ?? current;
  const refCursor = refPages.at(-1);
  const extra = useEnvironmentQuery(
    refCursor?.nextRef != null
      ? reviewEnvironment.graph({
          environmentId: target.environmentId,
          input: { ...input, snapshot: refCursor.snapshot, refOffset: refCursor.nextRef },
        })
      : null,
  );
  const refPage =
    !refCursor || extra.error || extra.isPending || extra.data?.snapshot !== initial?.snapshot
      ? null
      : extra.data;
  const info =
    initial && refCursor?.snapshot === initial.snapshot
      ? {
          ...initial,
          refs: [...refPages, ...(refPage ? [refPage] : [])].flatMap((p) => p.refs),
          nextRef: refPage?.nextRef ?? null,
        }
      : initial;
  const rows = [...pages, ...(current ? [current] : [])].flatMap((p) => p.commits);
  const layout = layoutHistory(rows);
  const branches = new Map<string, string[]>();
  for (const ref of info?.refs ?? []) {
    const names = branches.get(ref.hash) ?? [];
    names.push(ref.name);
    branches.set(ref.hash, names);
  }
  const menu = (info?.refs ?? []).map(({ name, hash }) => ({
    hash,
    value: name,
    label:
      (name === localMain
        ? gt("Local main")
        : name === info?.remoteMain
          ? gt("Remote main")
          : name.startsWith("refs/remotes/")
            ? gt("Remote")
            : name.startsWith("refs/tags/")
              ? gt("Tag")
              : gt("Local")) +
      " · " +
      shortRef(name),
  }));
  const base = baseline ?? info?.remoteMain ?? "";
  const chosen =
    rows.find((c) => c.hash === selection) ??
    (focus ? rows[0] : (first ?? current)?.commits.find((c) => c.hash === info?.head)) ??
    rows[0];
  const index = chosen ? rows.indexOf(chosen) : 0;
  const pageOffset = pages.reduce(
    (acc, p) => (p.next !== null && p.next <= index ? p.next : acc),
    0,
  );
  const pick = (c: GraphCommit) => setSelection(c.hash);
  const currentTree = trees.find((t) => t.path === currentPath);
  const active = focus || "";
  const local = menu.find((ref) => ref.value === localMain);
  const compareBranch = selection === null && focus.startsWith("refs/") && !!base;
  const hashValid = !/^0+$/.test(production) && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(production);
  return (
    <section className="space-y-3 text-sm">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:flex">
        <Button variant="ghost" size="sm" onClick={() => onTree(null)}>
          <ArrowLeftIcon />
          {gt("Worktrees")}
        </Button>
        <div className="min-w-0 flex-1 max-sm:col-span-2">
          <Choice
            label={gt("History")}
            value={active}
            items={[
              { value: "", label: gt("All local branches") },
              ...(active && !menu.some((m) => m.value === active)
                ? [
                    {
                      value: active,
                      label:
                        trees.find((t) => t.path === target.input.checkout && t.head === active)
                          ?.branch ?? active.slice(0, 10),
                    },
                  ]
                : []),
              ...menu,
            ]}
            onChange={setFocus}
          />
        </div>
        <span className="text-muted-foreground text-xs max-sm:hidden">{gt("Compare with")}</span>
        <div className="min-w-0 flex-1 max-sm:col-span-2">
          <Choice
            label={gt("Compare with")}
            value={base}
            items={[
              ...(!info?.remoteMain ? [{ value: "", label: gt("Choose baseline") }] : []),
              ...menu,
            ]}
            onChange={(value) => setBaseline(value || null)}
          />
        </div>
        <Button variant="ghost" size="icon-sm" aria-label={gt("Refresh graph")} onClick={refresh}>
          <RefreshCwIcon />
        </Button>
      </div>
      {info?.nextRef != null && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setRefPages([...refPages, refPage ?? info])}
        >
          {gt("Load more branches and tags")}
        </Button>
      )}
      {refCursor && extra.isPending && <p>{gt("Loading…")}</p>}
      {(query.error || extra.error) && (
        <p role="alert">{gt("History changed, unavailable or too large. Refresh the graph.")}</p>
      )}
      {info && !query.error && (
        <>
          <div className="grid min-h-0 gap-3 sm:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
            <div className="flex h-[37vh] min-w-0 flex-col overflow-hidden rounded-xl border sm:h-[60vh]">
              <div className="flex items-center justify-between gap-2 border-b bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                <span className="truncate">
                  {gt("HEAD · {branch}", {
                    branch: info.branch ? shortRef(info.branch) : gt("Detached HEAD"),
                  })}
                </span>
                <time>{new Date(info.measuredAt).toLocaleTimeString(locale)}</time>
              </div>
              {!rows.length && <p className="p-4">{gt("No commits yet.")}</p>}
              <div
                role="listbox"
                aria-label={gt("Commit history")}
                aria-activedescendant={chosen ? "commit-" + chosen.hash : undefined}
                tabIndex={0}
                className="flex min-h-0 flex-1 flex-col focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onKeyDown={(event) => {
                  const move = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
                  if (!move) return;
                  event.preventDefault();
                  const next = rows[index + move];
                  if (next) {
                    pick(next);
                    void list.current?.scrollToIndex({
                      index: index + move,
                      animated: false,
                      viewPosition: 0.5,
                    });
                  }
                }}
              >
                <LegendList
                  ref={list}
                  data={rows}
                  estimatedItemSize={48}
                  drawDistance={240}
                  keyExtractor={(c) => c.hash}
                  className="min-h-0 flex-1"
                  extraData={{ layout, branches, chosen, production, currentTree }}
                  renderItem={({ item: c, index: i }) => {
                    const names = branches.get(c.hash) ?? [];
                    const isHead = c.hash === info.head;
                    const isMerge = c.parents.length > 1;
                    return (
                      <button
                        id={"commit-" + c.hash}
                        type="button"
                        tabIndex={-1}
                        role="option"
                        aria-selected={c === chosen}
                        className="flex h-12 w-full items-center gap-1.5 px-2 text-left hover:bg-muted/50 aria-selected:bg-primary/10"
                        onClick={() => pick(c)}
                      >
                        <Track layout={layout} index={i} current={isHead} merge={isMerge} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1 text-sm font-medium">
                            {isMerge && (
                              <NetworkIcon className="size-3 shrink-0" aria-label={gt("Merge")} />
                            )}
                            <span className="truncate">
                              {c.subject || gt("Untitled commit")}
                              {c.shortened ? "…" : ""}
                            </span>
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {c.hash === production && (
                              <span className="text-foreground">{gt("Production")} · </span>
                            )}
                            {isHead && (
                              <span className="font-medium text-primary">{gt("HEAD")} · </span>
                            )}
                            {!isHead && currentTree?.head === c.hash && (
                              <>{gt("Current worktree")} · </>
                            )}
                            {names.length
                              ? names.slice(0, 3).map(shortRef).join(" · ") +
                                (names.length > 3 ? " …" : "")
                              : new Date(c.time * 1000).toLocaleDateString(locale)}
                          </span>
                        </span>
                        <span className="font-mono text-2xs text-muted-foreground">
                          {c.hash.slice(0, 7)}
                        </span>
                      </button>
                    );
                  }}
                />
              </div>
              {(query.isPending || current?.next != null) && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!current}
                  onClick={() => {
                    if (current) setPages([...pages, current]);
                  }}
                >
                  {query.isPending ? gt("Loading…") : gt("Load older commits")}
                </Button>
              )}
            </div>
            {chosen && (
              <GraphDetails
                key={chosen.hash + info.snapshot + String(compareBranch)}
                compareBranch={compareBranch}
                target={{
                  environmentId: target.environmentId,
                  input: {
                    ...input,
                    baseline: base,
                    snapshot: info.snapshot,
                    offset: pageOffset,
                  },
                }}
                commit={chosen}
                info={info}
                baseline={base}
                names={menu.filter((m) => m.hash === chosen.hash).map((m) => m.label)}
                trees={trees.filter((t) => t.head === chosen.hash)}
                onTree={onTree}
                onOpen={onOpen}
                production={production === chosen.hash}
              />
            )}
          </div>
          {info.shallow && (
            <p>{gt("Shallow history. Earlier parents and merge status may be unknown.")}</p>
          )}
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer wrap-anywhere">
              {gt("Local main")} · {local ? shortRef(local.value) : gt("Unknown")}　
              {gt("Remote main")} · {info.remoteMain ? shortRef(info.remoteMain) : gt("Unknown")}　
              {gt("Production")} · {hashValid ? production.slice(0, 10) : gt("Unknown")}
            </summary>
            <p className="my-2">
              {gt(
                "Remote main uses the saved origin/HEAD. Choose local main and enter only a confirmed production commit. These labels apply to this view only.",
              )}
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <Choice
                label={gt("Local main")}
                value={local?.value ?? ""}
                items={[
                  { value: "", label: gt("Local main unknown") },
                  ...menu.filter((m) => m.value.startsWith("refs/heads/")),
                ]}
                onChange={setLocalMain}
              />
              <Input
                size="compact"
                aria-label={gt("Confirmed production commit")}
                placeholder={gt("Confirmed production commit · full SHA")}
                value={production}
                onChange={(event) => setProduction(event.target.value.trim().toLowerCase())}
              />
            </div>
            {production && !hashValid && <p>{gt("Enter the full commit ID.")}</p>}
            {hashValid && !rows.some((c) => c.hash === production) && (
              <p>{gt("This commit is outside the loaded history.")}</p>
            )}
          </details>
        </>
      )}
      {!info && query.isPending && <p>{gt("Loading…")}</p>}
    </section>
  );
}
