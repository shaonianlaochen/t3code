import { previewRetention } from "@t3tools/client-runtime/state/review";
import type {
  EnvironmentId,
  ProjectId,
  WorktreeInventory,
  StoragePreview as Evidence,
} from "@t3tools/contracts";
import { useGT, useLocale, useMessages } from "gt-react";
import { formatBytes } from "../lib/formatBytes";
import { useServerConfigs } from "../state/entities";
import { Choice } from "./gitGraph/GraphChoice";

export function StoragePreview({
  inventory,
  tree,
  evidence,
  environmentId,
  projectId,
  days,
  setDays,
}: {
  inventory: WorktreeInventory;
  tree: WorktreeInventory["trees"][number];
  evidence: Evidence;
  environmentId: EnvironmentId;
  projectId: ProjectId;
  days: number | null;
  setDays: (days: number | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const config = useServerConfigs().get(environmentId);
  const model = previewRetention(inventory, tree, evidence, config, projectId, days, m);
  const show = (n: number | null) => (n === null ? gt("Unknown") : formatBytes(n));
  const choices = [
    { value: "keep", label: gt("Keep indefinitely") },
    ...[14, 30, 60, 90].map((n) => ({
      value: String(n),
      label: gt("Review after {days} days", { days: n }),
    })),
  ];
  return (
    <section className="mt-3 space-y-2 border-t pt-3" aria-label={gt("Storage preview")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium text-sm">{gt("Storage preview")}</h3>
        <span className="text-muted-foreground">{gt("Read only · no changes")}</span>
      </div>
      <p className="font-medium">
        {model.review
          ? gt("Check ownership and production use before any review.")
          : gt("Keep this worktree")}
      </p>
      <p className="text-muted-foreground">
        {gt("Last task activity · {when}", {
          when: evidence.lastActivity
            ? new Date(evidence.lastActivity).toLocaleString(locale)
            : gt("Unknown"),
        })}
      </p>
      <p>
        {gt("Simulated savings · {bytes} · rebuild time unknown", { bytes: show(model.savings) })}
      </p>
      <details>
        <summary className="cursor-pointer font-medium">{gt("Disk usage by category")}</summary>
        <dl className="my-2 space-y-1 tabular-nums">
          {model.groups.map(([label, size, cost]) => (
            <div key={label} className="flex items-baseline justify-between gap-3">
              <dt>
                {label} <span className="text-muted-foreground">· {cost}</span>
              </dt>
              <dd className="shrink-0">{show(size)}</dd>
            </div>
          ))}
        </dl>
        <p className="text-muted-foreground">
          {gt(
            "Categories use path hints. Linked files are counted separately. Do not add totals across worktrees.",
          )}
        </p>
      </details>
      <details>
        <summary className="cursor-pointer font-medium">{gt("Protection and retention")}</summary>
        <div className="mt-2 space-y-2 wrap-anywhere">
          {model.reasons.length > 0 && (
            <ul className="list-disc space-y-1 pl-4">
              {model.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          )}
          <p>
            {gt("This simulation keeps production, backups, user data and unverified outputs.")}
          </p>
          <p>
            {evidence.baseline && evidence.baselineHead
              ? gt("Saved baseline · {name} · {hash}", {
                  name: evidence.baseline,
                  hash: evidence.baselineHead.slice(0, 10),
                })
              : gt("Remote main unknown")}
          </p>
          {evidence.included === true && <p>{gt("The saved remote main contains this commit.")}</p>}
          <div className="space-y-1 border-t pt-2 text-muted-foreground">
            <p>
              {gt("Current rules · {source} · {rules}", {
                source: model.source,
                rules: model.current,
              })}
            </p>
            <p>{gt("Current file protection · {policy}", { policy: model.keep })}</p>
            <p>{gt("Simulated conditions only · {rules}", { rules: model.possible })}</p>
          </div>
        </div>
      </details>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{gt("Project draft")}</span>
        <div className="min-w-0">
          <Choice
            label={gt("Project draft")}
            items={choices}
            value={days === null ? "keep" : String(days)}
            onChange={(value) => setDays(value === "keep" ? null : Number(value))}
          />
        </div>
      </div>
      <p>{model.timing}</p>
      <p className="text-muted-foreground">
        {gt(
          "Time starts from the later of settlement and task activity. Closing discards the draft. Existing automatic cleanup is unchanged.",
        )}
      </p>
    </section>
  );
}
