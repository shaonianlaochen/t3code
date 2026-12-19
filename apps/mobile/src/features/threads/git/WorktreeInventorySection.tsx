import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ProjectId,
  type WorktreeInventoryInput,
} from "@t3tools/contracts";
import { previewRetention } from "@t3tools/client-runtime/state/review";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText } from "../../../components/ui/AppText";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { ListSection } from "../../../components/ui/ListSection";
import { formatBytes } from "../../../lib/formatBytes";
import { useEnvironmentServerConfig } from "../../../state/entities";
import { useEnvironmentQuery } from "../../../state/query";
import { reviewEnvironment } from "../../../state/review";
import { useEnvironmentScope } from "../../../state/session";
import { useReturnToThread } from "../thread-inspector-navigation";
import { GitGraphHistory } from "./GitGraphHistory";
import { SheetActionButton } from "./gitSheetComponents";

type Props = {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  repositories: readonly string[];
};
export function WorktreeInventorySection(props: Props) {
  return (
    <ProjectInventory
      key={JSON.stringify([props.environmentId, props.projectId, props.repositories])}
      {...props}
    />
  );
}

function ProjectInventory({ environmentId, projectId, repositories }: Props) {
  const gt = useGT();
  const m = useMessages();
  const [days, setDays] = useState<number | null>(14);
  const [expanded, setExpanded] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);
  const repository = choice ?? repositories[0];
  const input = repository ? { projectId, repository } : { projectId };
  const [graph, setGraph] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const [measure, setMeasure] = useState<WorktreeInventoryInput["measure"]>();
  const [selected, setSelected] = useState<string | null>(null);
  const config = useEnvironmentServerConfig(environmentId);
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canList = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const supported = config?.environment.capabilities.worktreeInventory && canRead && canList;
  const openThread = useReturnToThread();
  const result = useEnvironmentQuery(
    supported && visible ? reviewEnvironment.worktrees({ environmentId, input }) : null,
  );
  const details = useEnvironmentQuery(
    supported && visible && measure
      ? reviewEnvironment.worktrees({ environmentId, input: { ...input, measure } })
      : null,
  );
  const supportsPreview = config?.environment.capabilities.storagePreview;
  if (!supported) return null;
  const measured = measure && !details.error && !details.isPending ? details.data : null;
  const data = measured ?? result.data;
  const tree = data?.trees.find((t) => t.path === selected);
  const space = measured?.space;
  const preview = space?.preview;
  const model =
    measured && tree && preview
      ? previewRetention(measured, tree, preview, config ?? undefined, projectId, days, m)
      : null;
  const show = (value: number | null) => (value === null ? gt("Unknown") : formatBytes(value));
  if (
    visible &&
    config?.environment.capabilities.gitGraph &&
    graph !== null &&
    data &&
    !result.error
  )
    return (
      <GitGraphHistory
        environmentId={environmentId}
        input={graph && tree ? { ...input, focus: graph, checkout: tree.path } : input}
        trees={data.trees}
        onTree={(path) => {
          setGraph(null);
          setSelected(path || null);
          setMeasure(undefined);
          result.refresh();
        }}
      />
    );
  return (
    <>
      <SheetActionButton
        icon="square.split.2x1"
        label={visible ? gt("Hide worktrees") : gt("Inspect worktrees")}
        onPress={() => {
          setVisible(!visible);
          setDays(14);
          setExpanded(false);
          setMeasure(undefined);
          setSelected(null);
        }}
      />
      {visible && config?.environment.capabilities.gitGraph && data && !result.error && (
        <SheetActionButton
          icon="square.split.2x1"
          label={tree ? gt("Show in graph") : gt("Git graph")}
          onPress={() => setGraph(tree?.accessible && !/^0+$/.test(tree.head) ? tree.head : "")}
        />
      )}
      {visible && repositories.length > 1 && (
        <ListSection title={gt("Repository")}>
          {repositories.map((root, index) => (
            <ListChoiceRow
              key={root}
              label={root}
              selected={repository === root}
              separated={index > 0}
              onPress={() => {
                if (repository === root) return;
                setChoice(root);
                setSelected(null);
                setMeasure(undefined);
              }}
            />
          ))}
        </ListSection>
      )}
      {visible && (
        <ListSection
          title={gt("Worktree usage")}
          footer={data?.truncated ? gt("Showing a partial worktree or thread list.") : undefined}
        >
          {result.isPending || result.error ? (
            <AppText className="p-4">
              {result.isPending ? gt("Loading…") : gt("Cannot read worktrees for this repository.")}
            </AppText>
          ) : (
            data?.trees.map((item, index) => (
              <ListChoiceRow
                key={item.path}
                label={item.branch ?? gt("Detached HEAD")}
                selected={item.path === selected}
                separated={index > 0}
                description={[
                  item.main && gt("Main checkout"),
                  item.locked && gt("Locked"),
                  item.prunable && gt("Prunable"),
                  item.terminal && gt("Terminal open"),
                  item.path,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                onPress={() => {
                  if (measure) result.refresh();
                  setSelected(item.path);
                  setMeasure(undefined);
                }}
              />
            ))
          )}
        </ListSection>
      )}
      {visible && tree && !result.error && !result.isPending && (
        <View className="gap-2 px-3">
          <AppText selectable>{tree.path}</AppText>
          {tree.protected && <AppText>{gt("Protected by another or unknown binding.")}</AppText>}
          {tree.threads.length === 0 && (
            <AppText>{gt("No linked threads in this project. External use is unknown.")}</AppText>
          )}
          {tree.threads.map((thread) => (
            <SheetActionButton
              key={thread.id}
              icon="arrow.up.right.circle"
              label={[
                thread.title,
                thread.active && gt("Running"),
                thread.scheduled && gt("Scheduled"),
                thread.archived && gt("Archived"),
              ]
                .filter(Boolean)
                .join(" · ")}
              onPress={() => openThread({ environmentId, threadId: thread.id })}
            />
          ))}
          {tree.accessible ? (
            <>
              <SheetActionButton
                icon="folder"
                label={
                  details.isPending
                    ? gt("Cancel")
                    : supportsPreview
                      ? gt("Preview storage")
                      : gt("Measure files")
                }
                onPress={() => {
                  if (details.isPending) setMeasure(undefined);
                  else if (measure && !measure.common) details.refresh();
                  else
                    setMeasure({
                      path: tree.path,
                      head: tree.head,
                      common: false,
                      ...(supportsPreview ? { preview: true } : {}),
                    });
                }}
              />
              {tree.main && !details.isPending && (
                <SheetActionButton
                  icon="folder"
                  label={gt("Shared Git objects")}
                  onPress={() => {
                    if (measure?.common) details.refresh();
                    else setMeasure({ path: tree.path, head: tree.head, common: true });
                  }}
                />
              )}
            </>
          ) : (
            <AppText>{gt("This checkout is unavailable.")}</AppText>
          )}
          {details.error ? (
            <AppText>{gt("Measurement unavailable. Refresh the worktree list.")}</AppText>
          ) : (
            measured &&
            space &&
            !details.isPending && (
              <>
                <AppText>
                  {measure?.common ? gt("Shared Git objects") : gt("Worktree files")} ·{" "}
                  {new Date(measured.measuredAt).toLocaleTimeString()}
                </AppText>
                {measured.volume && (
                  <AppText>
                    {gt("{free} free of {total}", {
                      free: show(measured.volume.available),
                      total: show(measured.volume.capacity),
                    })}
                  </AppText>
                )}
                {space.incomplete && <AppText>{gt("Partial result")}</AppText>}
                <AppText>
                  {gt("Logical size {logical} · On disk {allocated}", {
                    logical: show(space.logical),
                    allocated: show(space.allocated),
                  })}
                </AppText>
                <AppText>
                  {preview
                    ? gt("Shared {shared} · Vite cache subset {cache}", {
                        shared: show(space.shared),
                        cache: show(space.cache),
                      })
                    : gt("Shared {shared} · Est. reclaimable {cache}", {
                        shared: show(space.shared),
                        cache: show(space.cache),
                      })}
                </AppText>
                <AppText textRole="footnote">
                  {measure?.common
                    ? gt("Counted once for the repository.")
                    : preview
                      ? gt(
                          "The Vite subset only counts ignored single-link cache files. Savings are unverified.",
                        )
                      : gt(
                          "Known external hard links are included in disk usage. Only ignored Vite cache files count toward the estimate.",
                        )}
                </AppText>
                {model && preview && (
                  <>
                    <AppText>
                      {model.review
                        ? gt("Check ownership and production use before any review.")
                        : gt("Keep this worktree")}
                    </AppText>
                    <AppText>
                      {gt("Last task activity · {when}", {
                        when: preview.lastActivity
                          ? new Date(preview.lastActivity).toLocaleString()
                          : gt("Unknown"),
                      })}
                    </AppText>
                    <AppText>
                      {gt("Simulated savings · {bytes} · rebuild time unknown", {
                        bytes: show(model.savings),
                      })}
                    </AppText>
                    <SheetActionButton
                      icon="folder"
                      label={expanded ? gt("Hide details") : gt("Protection and retention")}
                      onPress={() => setExpanded(!expanded)}
                    />
                    {expanded && (
                      <>
                        {model.groups.map(([name, size, cost]) => (
                          <AppText key={name} textRole="footnote">
                            {name} · {show(size)} · {cost}
                          </AppText>
                        ))}
                        <AppText textRole="footnote">
                          {gt(
                            "Categories use path hints. Linked files are counted separately. Do not add totals across worktrees.",
                          )}
                        </AppText>
                        {model.reasons.map((reason) => (
                          <AppText key={reason}>{reason}</AppText>
                        ))}
                        <AppText>
                          {gt(
                            "This simulation keeps production, backups, user data and unverified outputs.",
                          )}
                        </AppText>
                        {preview.baseline && preview.baselineHead && (
                          <AppText>
                            {gt("Saved baseline · {name} · {hash}", {
                              name: preview.baseline,
                              hash: preview.baselineHead.slice(0, 10),
                            })}
                          </AppText>
                        )}
                        {preview.included === true && (
                          <AppText>{gt("The saved remote main contains this commit.")}</AppText>
                        )}
                        <AppText>
                          {gt("Current rules · {source} · {rules}", {
                            source: model.source,
                            rules: model.current,
                          })}
                        </AppText>
                        <AppText>
                          {gt("Current file protection · {policy}", { policy: model.keep })}
                        </AppText>
                        <AppText>
                          {gt("Simulated conditions only · {rules}", { rules: model.possible })}
                        </AppText>
                        <ListSection title={gt("Project draft")}>
                          {[null, 14, 30, 60, 90].map((n, i) => (
                            <ListChoiceRow
                              key={n ?? "keep"}
                              selected={days === n}
                              separated={i > 0}
                              onPress={() => setDays(n)}
                              label={
                                n === null
                                  ? gt("Keep indefinitely")
                                  : gt("Review after {days} days", { days: n })
                              }
                            />
                          ))}
                        </ListSection>
                        <AppText>{model.timing}</AppText>
                        <AppText textRole="footnote">
                          {gt(
                            "Time starts from the later of settlement and task activity. Closing discards the draft. Existing automatic cleanup is unchanged.",
                          )}
                        </AppText>
                      </>
                    )}
                  </>
                )}
              </>
            )
          )}
        </View>
      )}
    </>
  );
}
