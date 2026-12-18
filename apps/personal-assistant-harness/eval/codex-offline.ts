import { getModelSelectionStringOptionValue, modelSelectionsEqual } from "@t3tools/shared/model";

// Only the fields consumed from Lio's already decoded, same-instance app-server
// discovery results. No CLI, credential store, thread creation or transport.
type Selection = Parameters<typeof modelSelectionsEqual>[0];
type Window = { usedPercent: number };
type Quota = {
  limitId?: string | null;
  planType?: string | null;
  primary?: Window | null;
  secondary?: Window | null;
  credits?: { hasCredits: boolean; unlimited: boolean } | null;
  rateLimitReachedType?: string | null;
  spendControlReached?: boolean | null;
  normalModelSlug?: string | null;
};
export interface Discovery {
  driver: string;
  selected: Selection;
  account: { type: string; planType?: string } | null;
  limits: {
    accountId?: string | null;
    ordinaryUsageAllowed?: boolean | null;
    rateLimits: Quota;
    rateLimitsByLimitId?: Readonly<Record<string, Quota>> | null;
  };
  models: readonly {
    model: string;
    hidden: boolean;
    supportedReasoningEfforts: readonly { reasoningEffort: string }[];
  }[];
}

function unavailable(q: Quota, plan: string, model: string) {
  const full = (w: Window) =>
    !Number.isFinite(w.usedPercent) || w.usedPercent < 0 || w.usedPercent >= 100;
  return (
    q.planType !== plan ||
    q.limitId !== "codex" ||
    !q.primary ||
    full(q.primary) ||
    (q.secondary && full(q.secondary)) ||
    q.rateLimitReachedType != null ||
    q.spendControlReached !== false ||
    !q.credits ||
    q.credits.hasCredits ||
    q.credits.unlimited ||
    (q.normalModelSlug != null && q.normalModelSlug !== model)
  );
}

export function inspectCodex(
  pin: { selection: Selection; accountId: string; plan: string },
  current: Discovery,
) {
  const { selected, account, limits, models } = current;
  const effort = getModelSelectionStringOptionValue(selected, "reasoningEffort");
  const exact = models.filter((m) => !m.hidden && m.model === selected.model);
  if (
    current.driver !== "codex" ||
    !modelSelectionsEqual(pin.selection, selected) ||
    !selected.instanceId ||
    !selected.model ||
    selected.model === "default" ||
    selected.options?.length !== 1 ||
    !effort ||
    effort === "default" ||
    exact.length !== 1 ||
    !exact[0]?.supportedReasoningEfforts.some((e) => e.reasoningEffort === effort)
  )
    return { status: "target_unavailable" } as const;
  if (
    !pin.accountId.trim() ||
    limits.accountId !== pin.accountId ||
    account?.type !== "chatgpt" ||
    !["pro", "prolite", "promax", "plus"].includes(pin.plan) ||
    account.planType !== pin.plan
  )
    return { status: "account_unavailable" } as const;
  const byId = limits.rateLimitsByLimitId;
  if (
    limits.ordinaryUsageAllowed !== true ||
    unavailable(limits.rateLimits, pin.plan, selected.model) ||
    (byId &&
      (Object.keys(byId).length !== 1 ||
        !byId.codex ||
        unavailable(byId.codex, pin.plan, selected.model)))
  )
    return { status: "quota_or_billing_unverified" } as const;

  // An account snapshot cannot guarantee subscription-only billing on the next turn.
  return { status: "offline_match_only", model: selected.model, effort, canInvoke: false } as const;
}
