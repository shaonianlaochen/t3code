import {
  EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  collectProviderUsageLimits,
  displayLimitWindows,
  hubRoutes,
  instanceHubs,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

export type ThreadDetailsLimits =
  | { readonly kind: "instance"; readonly limits: ServerProviderUsageLimits }
  | { readonly kind: "pool"; readonly windows: readonly LimitPoolWindow[] };

// collectLimitAccounts keys its input by environment; the card reads one, so any id serves.
const CARD_ENVIRONMENT = EnvironmentId.make("thread-details");

export function resolveThreadDetailsLimits(
  providerInstanceId: ProviderInstanceId | null,
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  if (!provider) return null;
  const report = collectProviderUsageLimits(provider.instanceId, providers, sources, now, model);
  // Only this instance's data: the report keeps one instance per login, and any other entry may be
  // a different login or workspace, so fall back to the instance's own snapshot.
  const own =
    report?.accounts.find((entry) => entry.instanceId === provider.instanceId)?.limits ??
    provider.usageLimits;
  if (!own) return null;
  const hubs = instanceHubs(provider, sources);
  if (limitsNotice(own) === null || hubs.length === 0) return { kind: "instance", limits: own };
  // An instance sent to a hub reads no limits of its own; its hub pools the accounts it spends.
  return hubPool(provider.driver, model, providers, hubs, now) ?? { kind: "instance", limits: own };
}

export function resolveThreadHttpQuotas(
  providerInstanceId: ProviderInstanceId | null,
  sources: UsageLimitSourceSnapshots,
) {
  if (providerInstanceId === null) return [];
  return sources.flatMap((source) =>
    source.kind === "http"
      ? (source.quotaAccounts ?? []).flatMap((account) =>
          account.providerInstanceId === providerInstanceId
            ? account.windows.map((window) => ({
                key: JSON.stringify([source.id, account.id, window.id]),
                accountLabel: account.label,
                window,
              }))
            : [],
        )
      : [],
  );
}

export type ThreadDetailsHttpQuotaEntry = ReturnType<typeof resolveThreadHttpQuotas>[number];

export interface HttpQuotaFreshnessHint {
  readonly kind: "stale" | "refreshFailed" | "staleAndRefreshFailed";
  readonly detail: string;
}

export interface ThreadDetailsUsageGroup {
  readonly id: string;
  readonly label: string;
  readonly active: boolean;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly resolved: ThreadDetailsLimits | null;
  readonly quotas: readonly ThreadDetailsHttpQuotaEntry[];
  readonly quotaFreshness: HttpQuotaFreshnessHint | null;
  readonly sourceError: string | null;
}

const DUAL_PINNED_PROVIDERS = [
  { key: "codex", driver: "codex", defaultLabel: "Codex" },
  { key: "antigravity", driver: "antigravity", defaultLabel: "Antigravity" },
] as const;

export function parseHttpQuotaFreshness(
  accountLabels: readonly string[],
): HttpQuotaFreshnessHint | null {
  for (const rawLabel of accountLabels) {
    const label = rawLabel.trim();
    if (!label) continue;
    const lower = label.toLowerCase();
    const isStale = /\bstale\b/.test(lower);
    const failed = lower.includes("last refresh failed") || lower.includes("refresh failed");
    if (isStale && failed) {
      return { kind: "staleAndRefreshFailed", detail: label };
    }
    if (failed) {
      return { kind: "refreshFailed", detail: label };
    }
    if (isStale) {
      return { kind: "stale", detail: label };
    }
  }
  return null;
}

function findPinnedProvider(
  targetDriver: string,
  activeProvider: ServerProvider | undefined,
  providers: readonly ServerProvider[],
): ServerProvider | null {
  if (activeProvider && String(activeProvider.driver) === targetDriver) {
    return activeProvider;
  }
  return (
    providers.find((entry) => entry.enabled && String(entry.driver) === targetDriver) ??
    providers.find((entry) => String(entry.driver) === targetDriver) ??
    providers.find((entry) => String(entry.instanceId).toLowerCase() === targetDriver) ??
    null
  );
}

function resolveHttpQuotasForGroup(
  targetKey: string,
  instanceId: ProviderInstanceId | null,
  sameDriverInstanceIds: readonly ProviderInstanceId[],
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
): {
  readonly quotas: readonly ThreadDetailsHttpQuotaEntry[];
  readonly quotaFreshness: HttpQuotaFreshnessHint | null;
  readonly sourceError: string | null;
} {
  const bound = resolveThreadHttpQuotas(instanceId, sources);
  const sameDriverFallback =
    bound.length > 0
      ? bound
      : sameDriverInstanceIds.flatMap((candidateId) =>
          candidateId === instanceId ? [] : resolveThreadHttpQuotas(candidateId, sources),
        );
  const quotas =
    sameDriverFallback.length > 0
      ? sameDriverFallback
      : sources.flatMap((source) =>
          source.kind === "http"
            ? (source.quotaAccounts ?? []).flatMap((account) => {
                const matchesFallback =
                  account.providerInstanceId === undefined &&
                  (account.id.toLowerCase().includes(targetKey) ||
                    account.label.toLowerCase().includes(targetKey) ||
                    source.label.toLowerCase().includes(targetKey));
                return matchesFallback
                  ? account.windows.map((window) => ({
                      key: JSON.stringify([source.id, account.id, window.id]),
                      accountLabel: account.label,
                      window,
                    }))
                  : [];
              })
            : [],
        );

  const accountLabels = [...new Set(quotas.map((entry) => entry.accountLabel))];
  const quotaFreshness = parseHttpQuotaFreshness(accountLabels);

  const otherDriverKeys = new Set(
    providers
      .map((entry) => String(entry.driver).toLowerCase())
      .filter((driver) => driver !== targetKey),
  );
  const matchingErrorSource =
    sources.find((source) => {
      if (source.kind !== "http" || !source.error) return false;
      const hasBoundAccount = (source.quotaAccounts ?? []).some(
        (account) =>
          (account.providerInstanceId !== undefined &&
            sameDriverInstanceIds.includes(account.providerInstanceId)) ||
          account.id.toLowerCase().includes(targetKey) ||
          account.label.toLowerCase().includes(targetKey),
      );
      return (
        hasBoundAccount ||
        source.label.toLowerCase().includes(targetKey) ||
        String(source.id).toLowerCase().includes(targetKey)
      );
    }) ??
    (targetKey === "antigravity" && quotas.length === 0
      ? sources.find((source) => {
          if (source.kind !== "http" || !source.error) return false;
          if ((source.quotaAccounts ?? []).length > 0) return false;
          const text = `${source.id} ${source.label}`.toLowerCase();
          return ![...otherDriverKeys].some((driver) => text.includes(driver));
        })
      : undefined);

  return {
    quotas,
    quotaFreshness,
    sourceError: matchingErrorSource?.error ?? null,
  };
}

/**
 * Always resolves both Codex and Antigravity quota groups regardless of the thread's active model,
 * while preserving the active provider's own group if the thread uses a third provider.
 */
export function resolveDualThreadDetailsGroups(
  providerInstanceId: ProviderInstanceId | null,
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): readonly ThreadDetailsUsageGroup[] {
  const activeProvider =
    providerInstanceId !== null
      ? providers.find((entry) => entry.instanceId === providerInstanceId)
      : undefined;

  const groups: ThreadDetailsUsageGroup[] = [];

  if (
    activeProvider &&
    !DUAL_PINNED_PROVIDERS.some((pinned) => pinned.driver === String(activeProvider.driver))
  ) {
    const resolved = resolveThreadDetailsLimits(
      activeProvider.instanceId,
      model,
      providers,
      sources,
      now,
    );
    const quotas = resolveThreadHttpQuotas(activeProvider.instanceId, sources);
    if (resolved || quotas.length > 0) {
      groups.push({
        id: `active:${activeProvider.instanceId}`,
        label: activeProvider.displayName ?? String(activeProvider.driver),
        active: true,
        providerInstanceId: activeProvider.instanceId,
        resolved,
        quotas,
        quotaFreshness: parseHttpQuotaFreshness(quotas.map((q) => q.accountLabel)),
        sourceError: null,
      });
    }
  }

  for (const pinned of DUAL_PINNED_PROVIDERS) {
    const matched = findPinnedProvider(pinned.driver, activeProvider, providers);
    const isActive =
      matched !== null && providerInstanceId !== null && matched.instanceId === providerInstanceId;
    const effectiveInstanceId = matched?.instanceId ?? null;
    const sameDriverInstanceIds = providers
      .filter((entry) => String(entry.driver) === pinned.driver)
      .map((entry) => entry.instanceId);
    const resolved =
      effectiveInstanceId !== null
        ? resolveThreadDetailsLimits(
            effectiveInstanceId,
            isActive ? model : null,
            providers,
            sources,
            now,
          )
        : null;
    const { quotas, quotaFreshness, sourceError } = resolveHttpQuotasForGroup(
      pinned.key,
      effectiveInstanceId,
      sameDriverInstanceIds,
      providers,
      sources,
    );
    groups.push({
      id: pinned.key,
      label: matched?.displayName ?? pinned.defaultLabel,
      active: isActive,
      providerInstanceId: effectiveInstanceId,
      resolved,
      quotas,
      quotaFreshness,
      sourceError,
    });
  }

  return groups;
}

export function nextPoolReset(window: LimitPoolWindow, now: number) {
  const pooled = window.members.length > 1;
  return (
    window.resets.find((reset) => reset.at > now && (!pooled || reset.restoresPercent > 0)) ?? null
  );
}

function hubPool(
  driver: ServerProvider["driver"],
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const routes = hubRoutes(sources, driver, model);
  const routed = sources.map((source) => ({
    ...source,
    accounts: source.accounts.filter(routes),
  }));
  const readable = routed
    .flatMap((source) => source.accounts)
    .filter((account) => limitsNotice(account.usageLimits) === null);
  if (readable.length === 0) return null;
  // A signed-in login joins the pool only as a fresher reading of an account the hub routes to.
  const signedIn = providers.filter((provider) =>
    readable.some(
      (account) =>
        account.driver === provider.driver &&
        account.workspaceId === provider.auth.workspaceId &&
        account.email !== undefined &&
        account.email.toLowerCase() === provider.auth.email?.toLowerCase(),
    ),
  );
  const presentations = new Map([
    [
      CARD_ENVIRONMENT,
      {
        entry: { target: { label: "" } },
        serverConfig: { providers: signedIn, usageLimitSources: routed },
      },
    ],
  ]);
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  return pools.length > 0 ? { kind: "pool", windows: pools.flatMap(displayLimitWindows) } : null;
}

export function poolSources(window: LimitPoolWindow) {
  const hubs = window.members.flatMap(({ account }) =>
    account.environments.length === 0 && account.sourceLabel ? [account.sourceLabel] : [],
  );
  const signedIn = window.members.some(({ account }) => account.environments.length > 0);
  return { hubs: [...new Set(hubs)], signedIn };
}
