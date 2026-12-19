import {
  isManagedSettingPath,
  type ProjectId,
  type ServerConfig,
  type StoragePreview,
  type WorktreeInventory,
} from "@t3tools/contracts";
import { resolveProjectSettings, resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

const day = 86_400_000;
type Tree = WorktreeInventory["trees"][number];

export function previewRetention(
  inventory: WorktreeInventory,
  tree: Tree,
  evidence: StoragePreview,
  config: Pick<ServerConfig, "settings" | "managedPolicy"> | undefined,
  projectId: ProjectId,
  days: number | null,
  resolve: MFunctionType = mFallback,
) {
  const rules = config?.settings && resolveWorktreeCleanup(config.settings, projectId);
  const project =
    config?.settings &&
    resolveProjectSettings(config.settings, projectId).sources.worktreeCleanup === "project";
  const locked =
    isManagedSettingPath(config?.managedPolicy, "worktreeCleanup") ||
    (rules &&
      Object.keys(rules).some((k) =>
        isManagedSettingPath(config?.managedPolicy, "storageCleanup." + k),
      ));
  const elapsed = (date: string | null) => {
    const ms = date ? Date.parse(inventory.measuredAt) - Date.parse(date) : NaN;
    return Number.isFinite(ms) && ms >= 0 ? ms : null;
  };
  const idle = elapsed(evidence.lastActivity);
  const settled = elapsed(evidence.settledAt);
  const elapsedDays =
    idle !== null && settled !== null ? Math.floor(Math.min(idle, settled) / day) : null;
  const reasons: string[] = [];
  if (inventory.truncated || inventory.space?.incomplete || inventory.space?.allocated == null)
    reasons.push(resolve(msg("Incomplete inventory")));
  if (evidence.changed)
    reasons.push(resolve(msg("Activity changed during the scan. Refresh to recheck.")));
  if (tree.main) reasons.push(resolve(msg("Main checkout")));
  if (tree.locked || tree.prunable || !tree.accessible || tree.branch === null)
    reasons.push(resolve(msg("Locked, detached or unavailable")));
  if (tree.protected || tree.threads.length !== 1 || !evidence.explicit || evidence.taskFolder)
    reasons.push(resolve(msg("Ownership is shared or unknown")));
  if (
    /(?:^|[\\/._-])(?:harness|crew|stage|prod|production|rollback|backups?)(?:$|[\\/._-])/i.test(
      tree.path + "/" + tree.branch,
    )
  )
    reasons.push(resolve(msg("Reserved workspace or branch")));
  if (tree.threads.some((t) => t.active || t.scheduled) || evidence.pinned)
    reasons.push(resolve(msg("Running, scheduled or pinned task")));
  if (evidence.idle !== true) reasons.push(resolve(msg("Pending work or task state unknown")));
  if (tree.terminal !== false) reasons.push(resolve(msg("Terminal open or status unknown")));
  if (evidence.localChanges !== false)
    reasons.push(resolve(msg("Local changes or unknown file status")));
  if (evidence.ignored !== false)
    reasons.push(resolve(msg("Ignored files have not been verified")));
  if (evidence.included !== true)
    reasons.push(
      evidence.included === false
        ? resolve(msg("Not merged into the saved remote main"))
        : resolve(msg("Merge status unknown")),
    );
  if (locked) reasons.push(resolve(msg("Managed retention policy")));
  if (!rules) reasons.push(resolve(msg("Current policy unavailable")));
  if (elapsedDays === null) reasons.push(resolve(msg("Settlement or activity unconfirmed")));
  const period = days !== null && Number.isInteger(days) && days >= 14 ? days : null;
  const due = period !== null && elapsedDays !== null && elapsedDays >= period;
  const matches: string[] = [];
  const enabled: string[] = [];
  const applicable = !tree.main && evidence.explicit && tree.threads.length === 1;
  if (rules) {
    if (rules.worktreeAfterDays !== null) {
      const label = resolve(msg("Inactive for {days} days", { days: rules.worktreeAfterDays }));
      enabled.push(label);
      if (idle !== null && idle > rules.worktreeAfterDays * day) matches.push(label);
    }
    if (rules.worktreeSettledAfterDays !== null) {
      const label = resolve(
        msg("Settled for {days} days", { days: rules.worktreeSettledAfterDays }),
      );
      enabled.push(label);
      if (elapsedDays !== null && elapsedDays >= rules.worktreeSettledAfterDays)
        matches.push(label);
    }
    if (rules.worktreeUnchanged) {
      const label = resolve(msg("No commits ahead"));
      enabled.push(label);
      if (
        !evidence.taskFolder &&
        evidence.included &&
        (settled !== null || tree.threads.some((t) => t.archived))
      )
        matches.push(label);
    }
    if (rules.worktreeOnMerge) enabled.push(resolve(msg("Merged PR · not checked")));
    if (rules.worktreeOnDelete) enabled.push(resolve(msg("Thread deletion · not simulated")));
  }
  const groups = [
    [resolve(msg("Source files")), evidence.groups.source, resolve(msg("Keep originals"))],
    [
      resolve(msg("Dependencies")),
      evidence.groups.dependencies,
      resolve(msg("Requires a verified install")),
    ],
    [resolve(msg("Build output")), evidence.groups.build, resolve(msg("Build inputs required"))],
    [resolve(msg("Cache")), evidence.groups.cache, resolve(msg("Verify regeneration first"))],
    [
      resolve(msg("Archives and backups")),
      evidence.groups.archives,
      resolve(msg("Keep in this preview")),
    ],
    [
      resolve(msg("Hard-linked files")),
      evidence.groups.linked,
      resolve(msg("Counted once, excluded from gains")),
    ],
    [
      resolve(msg("Other and user files")),
      evidence.groups.other,
      resolve(msg("Keep in this preview")),
    ],
  ] as const;
  return {
    groups,
    reasons,
    locked,
    due,
    elapsedDays,
    review: due && !reasons.length,
    savings:
      period === null ||
      (elapsedDays !== null && !due) ||
      (inventory.space?.incomplete === null && inventory.space.allocated === 0)
        ? 0
        : null,
    source: !rules
      ? resolve(msg("Unknown"))
      : project
        ? resolve(msg("Project override"))
        : resolve(msg("Inherited from environment")),
    current: !rules ? resolve(msg("Unknown")) : enabled.join(" · ") || resolve(msg("Off")),
    keep: !rules
      ? resolve(msg("Unknown"))
      : rules.worktreeKeepWhen === "any-local-files"
        ? resolve(msg("All local files"))
        : rules.worktreeKeepWhen === "tracked-changes"
          ? resolve(msg("Tracked changes only"))
          : resolve(msg("Uncommitted changes")),
    possible: !applicable
      ? resolve(msg("No single linked worktree owner"))
      : matches.join(" · ") || resolve(msg("No confirmed match")),
    timing:
      period === null
        ? resolve(msg("Keep indefinitely"))
        : elapsedDays === null
          ? resolve(msg("Review date unknown"))
          : due
            ? resolve(msg("Review age reached"))
            : resolve(msg("Review in {days} days", { days: period - elapsedDays })),
  };
}
