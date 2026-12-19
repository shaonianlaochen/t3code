import { Link } from "@tanstack/react-router";
import type {
  GraphCommit,
  GraphDiffKind,
  GitGraphPage,
  WorktreeInventory,
} from "@t3tools/contracts";
import { useGT, useLocale, useMessages } from "gt-react";
import { FolderGit2Icon } from "lucide-react";
import { useState } from "react";
import { getDiffLineStat, getRenderablePatch } from "../../lib/diffRendering";
import { useEnvironmentQuery } from "../../state/query";
import { reviewEnvironment } from "../../state/review";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Choice, shortRef, type GraphTarget } from "./GraphChoice";

function patchLines(patch: string, raw: boolean) {
  let position = 0;
  return patch
    .split("\n")
    .filter((line) => raw || !line.startsWith("index "))
    .map((line) => {
      const start = position;
      position += line.length + 1;
      return { line, start };
    });
}

export function GraphDetails({
  commit,
  compareBranch,
  info,
  target,
  baseline,
  trees,
  names,
  onTree,
  onOpen,
  production,
}: {
  commit: GraphCommit;
  compareBranch: boolean;
  info: GitGraphPage;
  target: GraphTarget;
  baseline: string;
  trees: WorktreeInventory["trees"];
  names: string[];
  onTree: (path: string) => void;
  onOpen: () => void;
  production: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const [parent, setParent] = useState(0);
  const [kind, setKind] = useState<GraphDiffKind>(compareBranch ? "range" : "commit");
  const query = useEnvironmentQuery(
    reviewEnvironment.graph({
      environmentId: target.environmentId,
      input: { ...target.input, detail: { hash: commit.hash, parent, kind } },
    }),
  );
  const detail = query.error || query.isPending ? null : query.data?.detail;
  const choices: { label: string; value: GraphDiffKind }[] = [
    { label: gt("This commit"), value: "commit" },
    { label: gt("Since common ancestor"), value: "range" },
  ];
  if (commit.hash === info.head)
    choices.push(
      { label: gt("Staged"), value: "staged" },
      { label: gt("Unstaged"), value: "unstaged" },
      { label: gt("Untracked files"), value: "untracked" },
    );
  const original = detail?.patch;
  const patch = original?.split("\n", 1500).join("\n") ?? original;
  const parsed =
    kind === "untracked" ? null : getRenderablePatch(patch ?? undefined, "graph", {}, m);
  const stat = parsed?.kind === "files" ? getDiffLineStat(parsed.files) : null;
  const base = info.refs.find((r) => r.name === baseline);
  return (
    <aside className="min-w-0 space-y-3 overflow-y-auto rounded-xl bg-muted/30 p-4 text-xs sm:h-[60vh]">
      <div className="space-y-1">
        <h3 className="wrap-anywhere text-base font-semibold">
          {commit.subject || gt("Untitled commit")}
          {commit.shortened ? "…" : ""}
        </h3>
        <div className="font-mono text-muted-foreground select-text break-all">{commit.hash}</div>
        <p className="text-muted-foreground">
          {new Date(commit.time * 1000).toLocaleString(locale)}
        </p>
        {(names.length > 0 || production) && (
          <p className="wrap-anywhere font-medium">
            {[
              ...names.slice(0, 4),
              ...(names.length > 4 ? ["…"] : []),
              ...(production ? [gt("Confirmed production commit")] : []),
            ].join(" · ")}
          </p>
        )}
      </div>
      {kind === "commit" &&
        (commit.parents.length > 1 ? (
          <div className="space-y-1">
            <p>{gt("Merge · select a parent to compare")}</p>
            <Choice
              label={gt("Parent commit")}
              value={String(parent)}
              items={commit.parents.map((hash, i) => ({
                value: String(i),
                label: i + 1 + " · " + hash.slice(0, 12),
              }))}
              onChange={(v) => setParent(Number(v))}
            />
          </div>
        ) : (
          <p className="text-muted-foreground">
            {commit.parents[0]
              ? gt("Parent · {hash}", { hash: commit.parents[0].slice(0, 12) })
              : info.shallow
                ? gt("History boundary")
                : gt("First commit")}
          </p>
        ))}
      {trees.map((tree) => (
        <div key={tree.path} className="space-y-1 overflow-hidden">
          <Button variant="outline" size="sm" onClick={() => onTree(tree.path)}>
            <FolderGit2Icon />
            <span className="truncate">{tree.branch ?? gt("Detached HEAD")}</span>
          </Button>
          <p className="wrap-anywhere text-muted-foreground">{tree.path}</p>
          {tree.threads.map((t) => (
            <Link
              key={t.id}
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams({
                environmentId: target.environmentId,
                threadId: t.id,
              })}
              onClick={onOpen}
              className="block truncate text-primary underline underline-offset-2"
            >
              {t.title}
            </Link>
          ))}
        </div>
      ))}
      {query.error ? (
        <p role="alert">{gt("History changed, unavailable or too large. Refresh the graph.")}</p>
      ) : query.isPending ? (
        <p>{gt("Loading…")}</p>
      ) : (
        detail && (
          <div className="space-y-1 border-t pt-3">
            {base && (
              <p className="wrap-anywhere text-muted-foreground">
                {shortRef(base.name)} · {base.hash.slice(0, 8)} → {commit.hash.slice(0, 8)}
              </p>
            )}
            {detail.ahead !== null && detail.behind !== null ? (
              <>
                <p className="font-medium text-sm">
                  {gt("{ahead} ahead · {behind} behind", {
                    ahead: detail.ahead,
                    behind: detail.behind,
                  })}
                </p>
                <p>
                  {detail.ahead
                    ? gt("This history contains commits not merged into the baseline.")
                    : gt("The baseline contains this commit.")}
                </p>
                {detail.behind > 0 && <p>{gt("The baseline also has commits missing here.")}</p>}
              </>
            ) : (
              <p>
                {base
                  ? gt("No confirmed common ancestor. Merge status unknown.")
                  : gt("Choose a baseline to check for unmerged work.")}
              </p>
            )}
          </div>
        )
      )}
      <Choice
        label={gt("Changes")}
        value={kind}
        items={choices}
        onChange={(name) => {
          const choice = choices.find((c) => c.value === name);
          if (choice) setKind(choice.value);
        }}
      />
      {kind === "range" && detail?.base && (
        <p>{gt("Common ancestor · {hash}", { hash: detail.base.slice(0, 12) })}</p>
      )}
      {kind !== "range" && kind !== "commit" && (
        <p className="wrap-anywhere">{target.input.checkout ?? target.input.repository}</p>
      )}
      {(detail?.truncated || original !== patch) && <p>{gt("Only part of this diff is shown.")}</p>}
      {stat && (
        <p className="font-mono text-muted-foreground">
          +{stat.additions}　−{stat.deletions}
        </p>
      )}
      {patch ? (
        <pre className="overflow-x-auto rounded-lg border bg-background/80 py-2 text-2xs leading-5 select-text">
          {patchLines(patch, kind === "untracked").map(({ line, start }) => (
            <span
              key={start}
              className={
                "block min-w-max px-2 " +
                (kind === "untracked" || line.startsWith("--- ") || line.startsWith("+++ ")
                  ? ""
                  : line.startsWith("+")
                    ? "bg-diff-addition/15"
                    : line.startsWith("-")
                      ? "bg-diff-deletion/15"
                      : line.startsWith("@@")
                        ? "text-muted-foreground"
                        : "")
              }
            >
              {line || " "}
            </span>
          ))}
        </pre>
      ) : (
        detail && <p>{patch === null ? gt("Diff unavailable.") : gt("No changes.")}</p>
      )}
    </aside>
  );
}
