import {
  connectionRouteKind,
  connectionRoutes,
  credentialConnectionId,
  type ConnectionCatalogEntry,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  type EnvironmentId,
  type OrchestrationV2ThreadShell as Row,
  type ThreadId,
  isListedThreadLineage,
} from "@t3tools/contracts";
import { projectThreadAwarenessV2, subagentAwaitsUser } from "@t3tools/shared/agentAwareness";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

function parseUrl(value: string) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function alertRoutes(entry: ConnectionCatalogEntry) {
  return connectionRoutes(entry).flatMap((route) => {
    const profile = Option.getOrNull(route.profile);
    const target = route.target;
    if (
      target._tag !== "BearerConnectionTarget" ||
      profile?._tag !== "BearerConnectionProfile" ||
      profile.authorization ||
      profile.connectionId !== target.connectionId ||
      profile.environmentId !== target.environmentId ||
      target.environmentId !== entry.target.environmentId
    )
      return [];
    const kind = connectionRouteKind(route);
    // A shared-address IP can belong to any VPN. It requires an explicit endpoint choice.
    if (kind !== "tailnet" && kind !== "vpn") return [];
    const url = parseUrl(profile.httpBaseUrl);
    const ws = parseUrl(profile.wsBaseUrl);
    if (
      !url ||
      !/^https?:$/.test(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return [];
    if (
      !ws ||
      ws.protocol !== (url.protocol === "https:" ? "wss:" : "ws:") ||
      ws.host !== url.host ||
      ws.username ||
      ws.password ||
      ws.search ||
      ws.hash
    )
      return [];
    const socketPath = ws.pathname === "/" || !ws.pathname ? "/ws" : ws.pathname;
    return [
      {
        id: JSON.stringify([target.connectionId, url.href, socketPath]),
        address: url.host,
        kind,
        profile,
        socketPath,
      },
    ];
  });
}

export function activeAlertRoute(entry: ConnectionCatalogEntry, prepared: PreparedConnection) {
  const target = prepared.target;
  const auth = prepared.httpAuthorization;
  if (
    !entry.enabled ||
    entry.unsupportedReason !== undefined ||
    entry.serverUpdateRequired ||
    target._tag !== "BearerConnectionTarget" ||
    prepared.environmentId !== entry.target.environmentId ||
    target.environmentId !== prepared.environmentId ||
    !auth ||
    (auth._tag === "Bearer"
      ? !auth.token
      : !auth.accessToken ||
        auth.directConnection?.connectionId !== credentialConnectionId(target.connectionId))
  )
    return null;
  const socket = parseUrl(prepared.socketUrl);
  if (!socket || socket.username || socket.password || socket.hash) return null;
  return (
    alertRoutes(entry).find(
      ({ profile, address, socketPath }) =>
        socket.host === address &&
        socket.protocol === (profile.httpBaseUrl.startsWith("https:") ? "wss:" : "ws:") &&
        socket.pathname === socketPath &&
        profile.connectionId === target.connectionId &&
        profile.httpBaseUrl === prepared.httpBaseUrl,
    ) ?? null
  );
}

type Kind = "waiting_for_input" | "waiting_for_approval" | "failed" | "completed";
export type LocalAlert = { thread: ThreadId; kind: Kind; key: string; at: number };
export type AlertHistory = Map<string, { key: string; at: number; posted: boolean }>;

function childRequests(rows: readonly Row[]) {
  const requests = new Map<ThreadId, NonNullable<Row["pendingRuntimeRequest"]>>();
  let byId: Map<ThreadId, Row> | undefined;
  for (const child of rows) {
    const request = child.pendingRuntimeRequest;
    if (
      !request ||
      child.deletedAt ||
      child.archivedAt ||
      child.delegatedFrom ||
      !subagentAwaitsUser(child)
    )
      continue;
    byId ??= new Map(rows.map((row) => [row.id, row]));
    let parent = child.lineage.parentThreadId;
    const seen = new Set([child.id]);
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      const row = byId.get(parent);
      if (!row || row.archivedAt || row.deletedAt || row.delegatedFrom) break;
      if (isListedThreadLineage(row.lineage)) {
        const previous = requests.get(parent);
        if (!previous || DateTime.isGreaterThan(request.createdAt, previous.createdAt))
          requests.set(parent, request);
        break;
      }
      parent = row.lineage.parentThreadId;
    }
  }
  return requests;
}

function currentAlert(
  environmentId: EnvironmentId,
  row: Row,
  child?: Row["pendingRuntimeRequest"],
): LocalAlert | null {
  if (
    row.archivedAt ||
    row.deletedAt ||
    row.delegatedFrom ||
    row.lastVisitedAt === undefined ||
    row.latestRunStopRequested ||
    !isListedThreadLineage(row.lineage)
  )
    return null;
  const request = row.pendingRuntimeRequest ?? child;
  if (request?.kind === "auth_refresh") return null;
  const phase = projectThreadAwarenessV2({
    environmentId,
    thread: row,
    project: { title: "" },
    pendingSubagentRequest: child
      ? {
          requestId: child.id,
          updatedAt: child.createdAt,
          waitsForInput: child.kind === "user_input",
        }
      : null,
  })?.phase;
  if (
    phase !== "waiting_for_input" &&
    phase !== "waiting_for_approval" &&
    phase !== "completed" &&
    phase !== "failed"
  )
    return null;
  const time = request ? request.createdAt : row.latestRunCompletedAt;
  const id = request ? request.id : row.latestRunId;
  if (!time || !id || (row.lastVisitedAt && !DateTime.isGreaterThan(time, row.lastVisitedAt)))
    return null;
  const at = DateTime.toEpochMillis(time);
  if (!Number.isFinite(at)) return null;
  return { thread: row.id, kind: phase, key: JSON.stringify([phase, id]), at };
}

export type PendingWake = { due: number; grouped: boolean };

export function reconcileAlerts(input: {
  environmentId: EnvironmentId;
  rows: readonly Row[];
  removed: ReadonlyMap<ThreadId, number>;
  previous: AlertHistory | null;
  visible: ThreadId | null;
  now: number;
  replaying?: boolean;
  pendingWakes?: ReadonlyMap<string, PendingWake>;
}) {
  const { environmentId, rows, previous, visible, now } = input;
  const children = childRequests(rows);
  const history: AlertHistory = new Map(previous);
  const posts: (LocalAlert & { grouped: boolean })[] = [];
  const cancel: string[] = [];
  const wakes = new Map<string, PendingWake>();
  let changed = previous === null;
  const live = new Set<string>();
  for (const row of rows) {
    const child = children.get(row.id);
    if (
      !child &&
      !row.pendingRuntimeRequest &&
      (!row.latestRunCompletedAt ||
        (row.lastVisitedAt && !DateTime.isGreaterThan(row.latestRunCompletedAt, row.lastVisitedAt)))
    )
      continue;
    const alert = currentAlert(environmentId, row, child);
    if (!alert) continue;
    const prior = previous?.get(row.id);
    const { at, key } = alert;
    const snoozeShell =
      row.snoozedUntil == null
        ? null
        : presentThreadShell(
            environmentId,
            row,
            child ? (child.kind === "user_input" ? "user_input" : "approval") : null,
          );
    const silent =
      visible === row.id ||
      (snoozeShell !== null &&
        (effectiveSnoozed(snoozeShell, {
          now: new Date(now).toISOString(),
        }) ||
          ((row.snoozedAt == null || at >= DateTime.toEpochMillis(row.snoozedAt)) &&
            effectiveSnoozed(snoozeShell, {
              now: new Date(at).toISOString(),
            }))));
    if (prior && (at < prior.at || key === prior.key)) {
      if (!silent && key === prior.key) live.add(row.id);
      continue;
    }
    const posted = !silent && previous !== null;
    // Like the Web client, allow a final background wake to supersede a progress wake.
    if (posted) {
      const token = JSON.stringify([row.id, key]);
      const pending = input.pendingWakes?.get(token);
      if (row.latestRunBackgroundWake && alert.kind === "completed") {
        const wake = pending ?? { due: now + 5_000, grouped: false };
        if (wake.due > now) {
          wakes.set(token, wake);
          continue;
        }
      }
      posts.push({ ...alert, grouped: pending?.grouped ?? false });
      live.add(row.id);
    }
    history.set(row.id, { key, at, posted });
    changed = true;
  }
  for (const [thread, mark] of history) {
    if (live.has(thread)) continue;
    if (previous?.get(thread)?.posted) {
      cancel.push(thread);
      history.set(thread, { ...mark, posted: false });
      changed = true;
    }
    // Partial snapshots omit idle rows. Only an explicit removal retires their watermark.
    if (input.removed.has(thread as ThreadId)) {
      history.delete(thread);
      changed = true;
    }
  }
  if (input.replaying && posts.length + wakes.size > 1) {
    for (const post of posts) post.grouped = true;
    for (const wake of wakes.values()) wake.grouped = true;
  }
  return { history, posts, cancel, changed, wakes };
}
