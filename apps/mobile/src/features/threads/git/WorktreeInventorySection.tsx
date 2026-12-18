import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ProjectId,
  type WorktreeInventoryInput,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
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
import { SheetActionButton } from "./gitSheetComponents";

export function WorktreeInventorySection({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}) {
  const gt = useGT();
  const [visible, setVisible] = useState(false);
  const [measure, setMeasure] = useState<WorktreeInventoryInput["measure"]>();
  const [selected, setSelected] = useState<string | null>(null);
  const config = useEnvironmentServerConfig(environmentId);
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canList = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const supported = config?.environment.capabilities.worktreeInventory && canRead && canList;
  const openThread = useReturnToThread();
  const result = useEnvironmentQuery(
    supported && visible
      ? reviewEnvironment.worktrees({ environmentId, input: { projectId } })
      : null,
  );
  const details = useEnvironmentQuery(
    supported && visible && measure
      ? reviewEnvironment.worktrees({ environmentId, input: { projectId, measure } })
      : null,
  );
  if (!supported) return null;
  const tree = result.data?.trees.find((t) => t.path === selected);
  const space = details.data?.space;
  const show = (value: number | null) => (value === null ? gt("Unknown") : formatBytes(value));
  return (
    <>
      <SheetActionButton
        icon="square.split.2x1"
        label={visible ? gt("Hide worktrees") : gt("Inspect worktrees")}
        onPress={() => {
          setVisible(!visible);
          setMeasure(undefined);
          setSelected(null);
        }}
      />
      {visible && (
        <ListSection
          title={gt("Worktree usage")}
          footer={
            result.data?.truncated ? gt("Showing a partial worktree or thread list.") : undefined
          }
        >
          {result.isPending || result.error ? (
            <AppText className="p-4">
              {result.isPending ? gt("Loading…") : gt("Cannot read worktrees for this repository.")}
            </AppText>
          ) : (
            result.data?.trees.map((item, index) => (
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
            <SheetActionButton
              icon="folder"
              label={details.isPending ? gt("Cancel") : gt("Measure files")}
              onPress={() => {
                if (details.isPending) setMeasure(undefined);
                else if (measure) details.refresh();
                else setMeasure({ path: tree.path, head: tree.head, common: false });
              }}
            />
          ) : (
            <AppText>{gt("This checkout is unavailable.")}</AppText>
          )}
          {details.error ? (
            <AppText>{gt("Measurement unavailable. Refresh the worktree list.")}</AppText>
          ) : (
            space &&
            !details.isPending && (
              <>
                {space.incomplete && <AppText>{gt("Partial result")}</AppText>}
                <AppText>
                  {gt("Logical size {logical} · On disk {allocated}", {
                    logical: show(space.logical),
                    allocated: show(space.allocated),
                  })}
                </AppText>
                <AppText>
                  {gt("Shared {shared} · Est. reclaimable {cache}", {
                    shared: show(space.shared),
                    cache: show(space.cache),
                  })}
                </AppText>
                <AppText textRole="footnote">
                  {gt(
                    "Shared blocks are included in disk usage. Only verified, ignored Vite cache files count toward the estimate.",
                  )}
                </AppText>
              </>
            )
          )}
        </View>
      )}
    </>
  );
}
