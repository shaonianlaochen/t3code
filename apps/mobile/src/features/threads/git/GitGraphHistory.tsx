import {
  type EnvironmentId,
  type GitGraphInput,
  type GitGraphPage,
  type WorktreeInventory,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText } from "../../../components/ui/AppText";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListSection } from "../../../components/ui/ListSection";
import { useEnvironmentQuery } from "../../../state/query";
import { reviewEnvironment } from "../../../state/review";
import { SheetActionButton } from "./gitSheetComponents";

export function GitGraphHistory({
  environmentId,
  input,
  trees,
  onTree,
}: {
  environmentId: EnvironmentId;
  input: GitGraphInput;
  trees: WorktreeInventory["trees"];
  onTree: (path: string) => void;
}) {
  const gt = useGT();
  const [previous, setPrevious] = useState<{ start: number; snapshot: string; next: number }[]>([]);
  const last = previous.at(-1);
  const cursor = last ? { snapshot: last.snapshot, offset: last.next } : null;
  const [start, setStart] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [parent, setParent] = useState(0);
  const request = { ...input, ...cursor };
  const query = useEnvironmentQuery(reviewEnvironment.graph({ environmentId, input: request }));
  const page = query.error || query.isPending ? null : query.data;
  const commit = page?.commits.find((c) => c.hash === selected);
  const details = useEnvironmentQuery(
    page && commit
      ? reviewEnvironment.graph({
          environmentId,
          input: {
            ...request,
            snapshot: page.snapshot,
            detail: { hash: commit.hash, parent, kind: "commit" },
          },
        })
      : null,
  );
  const refs = (data: GitGraphPage, hash: string) =>
    data.refs
      .filter((ref) => ref.hash === hash)
      .map((ref) => ref.name.replace(/^refs\/(heads|remotes|tags)\//, ""))
      .join(" · ");
  const detail = details.error || details.isPending ? null : details.data?.detail;
  const reset = () => {
    setSelected(null);
    setParent(0);
  };
  return (
    <View className="gap-2">
      <SheetActionButton icon="arrow.left" label={gt("Worktrees")} onPress={() => onTree("")} />
      {query.error || details.error ? (
        <AppText>{gt("History changed, unavailable or too large. Refresh the graph.")}</AppText>
      ) : null}
      {query.isPending && <AppText>{gt("Loading…")}</AppText>}
      {page && (
        <>
          <ListSection
            title={gt("Commit history")}
            footer={
              page.shallow
                ? gt("Shallow history. Earlier parents and merge status may be unknown.")
                : undefined
            }
          >
            {page.commits.slice(start, start + 12).map((c, i) => (
              <ListChoiceRow
                key={c.hash}
                label={c.subject + (c.shortened ? "…" : "")}
                selected={selected === c.hash}
                separated={i > 0}
                description={[
                  c.hash === page.head && gt("HEAD"),
                  c.parents.length > 1 && gt("Merge"),
                  c.hash.slice(0, 8),
                  refs(page, c.hash),
                ]
                  .filter(Boolean)
                  .join(" · ")}
                onPress={() => {
                  setSelected(c.hash);
                  setParent(0);
                }}
              />
            ))}
          </ListSection>
          {page.nextRef != null && (
            <AppText>{gt("Only some branches and tags are shown.")}</AppText>
          )}
          {page.commits.length === 0 && <AppText>{gt("No commits yet.")}</AppText>}
          {commit && (
            <>
              <AppText selectable>{commit.hash}</AppText>
              {commit.parents.map((id, i) => (
                <ListChoiceRow
                  key={id}
                  selected={i === parent}
                  label={gt("Parent · {hash}", { hash: id.slice(0, 12) })}
                  onPress={() => setParent(i)}
                />
              ))}
              {trees
                .filter((tree) => tree.head === commit.hash)
                .map((tree) => (
                  <SheetActionButton
                    key={tree.path}
                    icon="folder"
                    label={tree.path}
                    onPress={() => onTree(tree.path)}
                  />
                ))}
              {details.isPending && <AppText>{gt("Loading…")}</AppText>}
              {detail && (
                <>
                  <AppText>
                    {page.remoteMain && detail.ahead !== null && detail.behind !== null
                      ? page.remoteMain +
                        " · " +
                        gt("{ahead} ahead · {behind} behind", {
                          ahead: detail.ahead,
                          behind: detail.behind,
                        })
                      : gt("No confirmed common ancestor. Merge status unknown.")}
                  </AppText>
                  <AppText selectable textRole="footnote">
                    {detail.patch === null
                      ? gt("Diff unavailable.")
                      : detail.patch.slice(0, 4000) || gt("No changes.")}
                  </AppText>
                  {(detail.truncated || (detail.patch?.length ?? 0) > 4000) && (
                    <AppText>{gt("Only part of this diff is shown.")}</AppText>
                  )}
                </>
              )}
            </>
          )}
          {(start > 0 || cursor) && (
            <SheetActionButton
              icon="arrow.left"
              label={gt("Newer commits")}
              onPress={() => {
                reset();
                if (start > 0) setStart(start - 12);
                else if (last) {
                  setStart(last.start);
                  setPrevious(previous.slice(0, -1));
                }
              }}
            />
          )}
          {(start + 12 < page.commits.length || page.next !== null) && (
            <SheetActionButton
              icon="arrow.right"
              label={gt("Load older commits")}
              onPress={() => {
                reset();
                if (start + 12 < page.commits.length) setStart(start + 12);
                else if (page.next !== null) {
                  setPrevious([...previous, { snapshot: page.snapshot, start, next: page.next }]);
                  setStart(0);
                }
              }}
            />
          )}
        </>
      )}
    </View>
  );
}
