import { expect, it } from "vite-plus/test";
import {
  EnvironmentId,
  RuntimeRequestId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import {
  BearerConnectionTarget,
  BearerConnectionProfile,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { v2ThreadShell as base } from "../../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";
import { activeAlertRoute, reconcileAlerts, type AlertHistory } from "./tailnetAlerts";

const environmentId = EnvironmentId.make("lab");
const at = (n: number) => DateTime.makeUnsafe(1781913600000 + n * 1000);
const run = (n: number): OrchestrationV2ThreadShell => ({
  ...base,
  status: "completed",
  latestRunId: RunId.make("r" + n),
  latestRunCompletedAt: at(n),
  updatedAt: at(n),
});
const request = (n: number, input = false): OrchestrationV2ThreadShell => ({
  ...base,
  status: "waiting",
  pendingRuntimeRequest: {
    id: RuntimeRequestId.make("q" + n),
    kind: input ? "user_input" : "command",
    createdAt: at(n),
  },
});
const check = (
  rows: readonly OrchestrationV2ThreadShell[],
  previous: AlertHistory | null = new Map(),
  visible: ThreadId | null = null,
) =>
  reconcileAlerts({
    environmentId,
    rows,
    previous,
    visible,
    now: DateTime.toEpochMillis(at(15)),
    removed: new Map(),
  });

it("silently anchors the first live shell, replaces and cancels a thread, and ignores old clocks", () => {
  const start = check([run(1)], null);
  expect(start.posts).toEqual([]);
  const first = check([request(2)], start.history);
  expect(first.posts.map((p) => p.kind)).toEqual(["waiting_for_approval"]);
  expect(check([{ ...request(2), title: "renamed" }], first.history).changed).toBe(false);
  const second = check([request(3, true)], first.history);
  expect(second.posts.map((p) => p.kind)).toEqual(["waiting_for_input"]);
  const done = check([run(4)], second.history);
  expect(done.posts.map((p) => p.kind)).toEqual(["completed"]);
  const failed = check([{ ...run(5), status: "failed" }], done.history);
  expect(failed.posts.map((p) => p.kind)).toEqual(["failed"]);
  expect(check([base], failed.history).cancel).toEqual([base.id]);
  expect(check([run(3)], failed.history).posts).toEqual([]);
  expect(check([run(4)], check([], done.history).history).posts).toEqual([]);
});
it("keeps visible, read, missing visits, archived, stopped, settled and snoozed results quiet", () => {
  const done = run(2);
  for (const patch of [
    { lastVisitedAt: at(2) },
    { lastVisitedAt: undefined },
    { archivedAt: at(3) },
    { deletedAt: at(3) },
    { latestRunStopRequested: true },
    { settledOverride: "settled" },
    { snoozedAt: at(1), snoozedUntil: at(10) },
    { latestRunCompletedAt: null },
    { latestRunId: null },
  ] as const)
    expect(check([{ ...done, ...patch }]).posts).toEqual([]);
  const seen = check([done], new Map(), base.id);
  expect(seen.posts).toEqual([]);
  expect(check([done], seen.history).posts).toEqual([]);
  expect(check([run(3)], seen.history).posts).toHaveLength(1);
  expect(check([{ ...run(3), lastVisitedAt: at(2) }]).posts).toHaveLength(1);
});
it("rolls user-only child requests into the parent with the original request identity", () => {
  const child = (n: number, userOnly: boolean, input = true): OrchestrationV2ThreadShell => {
    const row = request(n, input);
    return {
      ...row,
      id: ThreadId.make("child"),
      activityRunStatus: "waiting",
      pendingRuntimeRequest: { ...row.pendingRuntimeRequest!, userOnly },
      lineage: { rootThreadId: base.id, parentThreadId: base.id, relationshipToParent: "subagent" },
    };
  };
  const snoozed = { ...base, snoozedAt: at(1), snoozedUntil: at(25) };
  expect(check([snoozed, child(2, false)]).posts).toEqual([]);
  expect(check([snoozed, child(2, true)]).posts).toMatchObject([
    { thread: base.id, kind: "waiting_for_input" },
  ]);
  expect(check([snoozed, child(2, false, false)]).posts).toMatchObject([
    { thread: base.id, kind: "waiting_for_approval" },
  ]);
  expect(check([base, child(1, false)]).posts).toEqual([]);
  const first = check([base, child(1, true)]);
  expect(first.posts).toMatchObject([
    { thread: base.id, kind: "waiting_for_input", at: DateTime.toEpochMillis(at(1)) },
  ]);
  expect(check([base, child(2, true)], first.history).posts).toHaveLength(1);
  expect(check([base], first.history).cancel).toEqual([base.id]);
});

it("binds an authenticated direct connection to the exact endpoint, including explicit VPN choices", () => {
  const target = new BearerConnectionTarget({ environmentId, connectionId: "c", label: "paired" });
  const route = (host: string, cloud = false) => {
    const httpBaseUrl = "https://" + host + "/";
    const profile = new BearerConnectionProfile({
      environmentId,
      connectionId: "c",
      label: "paired",
      httpBaseUrl,
      wsBaseUrl: "wss://" + host + "/",
      ...(cloud ? { authorization: "t3-connect" as const } : {}),
    });
    const entry = { target, enabled: true, profile: Option.some(profile) };
    const prepared: PreparedConnection = {
      environmentId,
      target,
      label: "paired",
      httpBaseUrl,
      socketUrl: profile.wsBaseUrl + "ws?ticket=test",
      httpAuthorization: { _tag: "Bearer", token: "mock" },
    };
    return { entry, prepared };
  };
  const primary = route("lab.example.ts.net");
  const { entry, prepared } = primary;
  expect(activeAlertRoute(entry, prepared)?.kind).toBe("tailnet");
  for (const socketUrl of [
    "wss://other.ts.net/ws",
    "ws://lab.example.ts.net/ws",
    "wss://lab.example.ts.net/other",
    "wss://test@lab.example.ts.net/ws",
    "bad",
  ])
    expect(activeAlertRoute(entry, { ...prepared, socketUrl })).toBeNull();
  const vpn = route("100.68.2.1");
  expect(activeAlertRoute(vpn.entry, vpn.prepared)?.kind).toBe("vpn");
  expect(activeAlertRoute(entry, vpn.prepared)).toBeNull();
  expect(activeAlertRoute(entry, { ...prepared, httpAuthorization: null })).toBeNull();
  expect(activeAlertRoute({ ...entry, enabled: false }, prepared)).toBeNull();
  for (const r of [route("192.168.0.1"), route("example.org"), route("lab.example.ts.net", true)])
    expect(activeAlertRoute(r.entry, r.prepared)).toBeNull();
});
