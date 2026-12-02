import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshot,
  UsageLimitSourceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  parseHttpQuotaFreshness,
  poolSources,
  resolveDualThreadDetailsGroups,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const checkedAt = "2026-10-30T11:59:00.000Z";
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("claudeAgent");

function limitsAt(usedPercent: number): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent,
        windowDurationMins: 300,
        resetsAt: "2026-10-30T13:17:00.000Z",
      },
    ],
  };
}

const unsupported: ServerProviderUsageLimits = {
  checkedAt,
  windows: [],
  unavailable: { reason: "unsupported" },
};

function claudeInstance(usageLimits: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId,
    driver: claude,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
      type: "customEndpoint",
      label: "Custom API endpoint",
      endpoint: "http://127.0.0.1:8317",
    },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

interface HubAccountInput {
  readonly id: string;
  readonly driver?: ProviderDriverKind;
  readonly models?: readonly string[];
  readonly limits: ServerProviderUsageLimits;
}

function hub(
  label: string,
  accounts: readonly HubAccountInput[],
  origin = "http://127.0.0.1:8317",
): UsageLimitSourceSnapshot {
  return {
    id: UsageLimitSourceId.make(label),
    kind: "cliproxy",
    label,
    origin,
    checkedAt,
    accounts: accounts.map((account) => ({
      id: account.id,
      driver: account.driver ?? claude,
      ...(account.models ? { models: account.models } : {}),
      usageLimits: account.limits,
    })),
  };
}

function shown(
  own: ServerProviderUsageLimits,
  sources: readonly UsageLimitSourceSnapshot[],
  model: string | null,
) {
  const resolved = resolveThreadDetailsLimits(
    instanceId,
    model,
    [claudeInstance(own)],
    sources,
    now,
  );
  if (resolved?.kind !== "pool") return resolved;
  return {
    kind: resolved.kind,
    rows: resolved.windows.map((window) => ({
      label: window.label,
      left: window.remainingPercent,
      accounts: window.members.length,
      from: poolSources(window),
    })),
  };
}

describe("resolveThreadDetailsLimits", () => {
  it("keeps an instance's failed reading instead of a hub it is not sent to", () => {
    const failed: ServerProviderUsageLimits = {
      checkedAt,
      windows: [],
      unavailable: { reason: "probeFailed" },
    };
    const direct = { ...claudeInstance(failed), auth: { status: "authenticated" as const } };
    const elsewhere = claudeInstance(unsupported);
    const readableHub = hub("Hub", [{ id: "a.json", limits: limitsAt(20) }]);
    const otherHub = hub("Other", [{ id: "a.json", limits: limitsAt(20) }], "http://hub");
    expect(resolveThreadDetailsLimits(instanceId, null, [direct], [readableHub], now)).toEqual({
      kind: "instance",
      limits: failed,
    });
    expect(resolveThreadDetailsLimits(instanceId, null, [elsewhere], [otherHub], now)).toEqual({
      kind: "instance",
      limits: unsupported,
    });
  });

  it("pools only the accounts the hub routes the model to, even of another driver", () => {
    const sources = [
      hub("Hub", [
        { id: "a.json", models: ["claude-opus-5-5"], limits: limitsAt(10) },
        { id: "c.json", driver: codex, models: ["gpt-5.6-sol"], limits: limitsAt(30) },
      ]),
    ];
    expect(shown(unsupported, sources, "gpt-5.6-sol[1m]")).toEqual({
      kind: "pool",
      rows: [{ label: "Session", left: 70, accounts: 1, from: { hubs: ["Hub"], signedIn: false } }],
    });
  });
});

describe("resolveThreadHttpQuotas", () => {
  it("shows only the quota accounts bound to the thread's provider instance", () => {
    const window = { id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 35 } as const;
    const source: UsageLimitSourceSnapshot = {
      id: UsageLimitSourceId.make("quota"),
      kind: "http",
      label: "Quota server",
      checkedAt,
      accounts: [],
      quotaAccounts: [
        { id: "bound", label: "Work plan", providerInstanceId: instanceId, windows: [window] },
        { id: "unbound", label: "Unbound", windows: [window] },
        {
          id: "other",
          label: "Other plan",
          providerInstanceId: ProviderInstanceId.make("other"),
          windows: [window],
        },
      ],
    };
    expect(
      resolveThreadHttpQuotas(instanceId, [source]).map((quota) => quota.accountLabel),
    ).toEqual(["Work plan"]);
    expect(resolveThreadHttpQuotas(null, [source])).toEqual([]);
  });
});

describe("parseHttpQuotaFreshness", () => {
  it("detects fresh, stale, refresh failed, and combined labels", () => {
    expect(
      parseHttpQuotaFreshness(["Antigravity · refreshed 2026-12-02 10:30 UTC (5m ago)"]),
    ).toBeNull();
    expect(
      parseHttpQuotaFreshness(["Antigravity · stale (2h ago, refreshed 2026-12-02 10:30 UTC)"]),
    ).toEqual({
      kind: "stale",
      detail: "Antigravity · stale (2h ago, refreshed 2026-12-02 10:30 UTC)",
    });
    expect(parseHttpQuotaFreshness(["Antigravity · cached 15m ago (last refresh failed)"])).toEqual(
      {
        kind: "refreshFailed",
        detail: "Antigravity · cached 15m ago (last refresh failed)",
      },
    );
    expect(parseHttpQuotaFreshness(["Antigravity · stale (2h ago, last refresh failed)"])).toEqual({
      kind: "staleAndRefreshFailed",
      detail: "Antigravity · stale (2h ago, last refresh failed)",
    });
  });
});

describe("resolveDualThreadDetailsGroups", () => {
  const codexId = ProviderInstanceId.make("codex");
  const antigravityId = ProviderInstanceId.make("antigravity");
  const antigravityDriver = ProviderDriverKind.make("antigravity");

  const codexProvider: ServerProvider = {
    instanceId: codexId,
    driver: codex,
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: limitsAt(25),
  };

  const antigravityProvider: ServerProvider = {
    instanceId: antigravityId,
    driver: antigravityDriver,
    displayName: "Antigravity",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: unsupported,
  };

  function antigravitySource(
    label: string,
    options?: { error?: string; omitAccounts?: boolean },
  ): UsageLimitSourceSnapshot {
    return {
      id: UsageLimitSourceId.make("antigravity-http"),
      kind: "http",
      label: "Antigravity Quota",
      checkedAt,
      accounts: [],
      ...(options?.error ? { error: options.error } : {}),
      quotaAccounts: options?.omitAccounts
        ? []
        : [
            {
              id: "antigravity-local",
              label,
              providerInstanceId: antigravityId,
              windows: [
                { id: "gemini-5h", kind: "session", label: "Gemini · 5-hour", usedPercent: 40 },
                { id: "gemini-weekly", kind: "weekly", label: "Gemini · Weekly", usedPercent: 18 },
              ],
            },
          ],
    };
  }

  it("shows both Codex and Antigravity groups in either session and preserves both when switching models", () => {
    const sources = [antigravitySource("Antigravity · refreshed 2026-12-02 10:30 UTC (5m ago)")];
    const providers = [codexProvider, antigravityProvider];

    const fromCodex = resolveDualThreadDetailsGroups(
      codexId,
      "gpt-6.2-sol",
      providers,
      sources,
      now,
    );
    expect(fromCodex.map((g) => ({ id: g.id, label: g.label, active: g.active }))).toEqual([
      { id: "codex", label: "Codex", active: true },
      { id: "antigravity", label: "Antigravity", active: false },
    ]);
    expect(fromCodex[0]?.resolved?.kind).toBe("instance");
    expect(fromCodex[1]?.quotas.map((q) => q.window.id)).toEqual(["gemini-5h", "gemini-weekly"]);

    const fromAntigravity = resolveDualThreadDetailsGroups(
      antigravityId,
      "gemini-4-neon",
      providers,
      sources,
      now,
    );
    expect(fromAntigravity.map((g) => ({ id: g.id, label: g.label, active: g.active }))).toEqual([
      { id: "codex", label: "Codex", active: false },
      { id: "antigravity", label: "Antigravity", active: true },
    ]);
    expect(fromAntigravity[0]?.resolved?.kind).toBe("instance");
    expect(fromAntigravity[1]?.quotas.map((q) => q.window.id)).toEqual([
      "gemini-5h",
      "gemini-weekly",
    ]);
  });

  it("keeps Antigravity readings visible when Codex data is missing", () => {
    const sources = [antigravitySource("Antigravity · stale (2h ago, last refresh failed)")];
    const groups = resolveDualThreadDetailsGroups(
      antigravityId,
      "gemini-4-neon",
      [antigravityProvider],
      sources,
      now,
    );
    expect(groups[0]).toMatchObject({ id: "codex", resolved: null, quotas: [] });
    expect(groups[1]?.quotas).toHaveLength(2);
    expect(groups[1]?.quotaFreshness?.kind).toBe("staleAndRefreshFailed");
  });

  it("keeps Codex readings visible and surfaces HTTP source errors when Antigravity fails", () => {
    const sources = [
      antigravitySource("Antigravity", {
        omitAccounts: true,
        error: "HTTP 503 Service Unavailable",
      }),
    ];
    const groups = resolveDualThreadDetailsGroups(
      codexId,
      "gpt-6.2-sol",
      [codexProvider, antigravityProvider],
      sources,
      now,
    );
    expect(groups[0]?.resolved?.kind).toBe("instance");
    expect(groups[1]?.quotas).toEqual([]);
    expect(groups[1]?.sourceError).toBe("HTTP 503 Service Unavailable");
  });

  it("retains a third active provider alongside Codex and Antigravity", () => {
    const sources = [antigravitySource("Antigravity · refreshed 2026-12-02 10:30 UTC (5m ago)")];
    const groups = resolveDualThreadDetailsGroups(
      instanceId,
      "claude-opus-5-5",
      [claudeInstance(limitsAt(15)), codexProvider, antigravityProvider],
      sources,
      now,
    );
    expect(groups.map((g) => g.id)).toEqual([`active:${instanceId}`, "codex", "antigravity"]);
  });

  it("surfaces HTTP errors even when a failed source uses a generic label without 'antigravity'", () => {
    const genericFailedSource: UsageLimitSourceSnapshot = {
      id: UsageLimitSourceId.make("local-http-1"),
      kind: "http",
      label: "Quota",
      checkedAt,
      accounts: [],
      quotaAccounts: [],
      error: "Connection refused",
    };
    const groups = resolveDualThreadDetailsGroups(
      codexId,
      "gpt-6.2-sol",
      [codexProvider, antigravityProvider],
      [genericFailedSource],
      now,
    );
    expect(groups[0]?.resolved?.kind).toBe("instance");
    expect(groups[1]?.quotas).toEqual([]);
    expect(groups[1]?.sourceError).toBe("Connection refused");
  });

  it("keeps configured Antigravity HTTP readings visible when switching to a second Antigravity instance", () => {
    const workAntigravityId = ProviderInstanceId.make("antigravity-work");
    const workAntigravityProvider: ServerProvider = {
      ...antigravityProvider,
      instanceId: workAntigravityId,
      displayName: "Antigravity Work",
    };
    const sources = [antigravitySource("Antigravity · refreshed 2026-01-15 10:30 UTC (5m ago)")];
    const groups = resolveDualThreadDetailsGroups(
      workAntigravityId,
      "gemini-4-neon",
      [codexProvider, antigravityProvider, workAntigravityProvider],
      sources,
      now,
    );
    expect(groups[1]?.active).toBe(true);
    expect(groups[1]?.quotas.map((q) => q.window.id)).toEqual(["gemini-5h", "gemini-weekly"]);
    expect(groups[1]?.quotas[0]?.accountLabel).toContain("Antigravity");
  });
});
