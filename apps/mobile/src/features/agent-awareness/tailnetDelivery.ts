import { runtime } from "@t3tools/shared/distribution";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  sessionGrantsScope,
} from "@t3tools/contracts";
import { parseThreadKey } from "@t3tools/client-runtime/state/entities";
import { T3_CONNECT_INCLUDED } from "@t3tools/shared/connectBuild";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import Storage from "expo-sqlite/kv-store";
import { PermissionsAndroid, Platform } from "react-native";
import { environmentCatalog } from "../../connection/catalog";
import { subscribeAppActive } from "../../lib/appState";
import { appAtomRegistry as registry } from "../../state/atom-registry";
import { environmentSession } from "../../state/session";
import { environmentShell } from "../../state/shell";
import { visibleThreadAtom } from "../../state/visibleThread";
import {
  activeAlertRoute,
  alertRoutes,
  reconcileAlerts,
  type AlertHistory,
  type PendingWake,
} from "./tailnetAlerts";

interface LocalNotifications {
  allowed(): boolean;
  post(
    environment: string,
    thread: string,
    kind: string,
    scheme: string,
    grouped: boolean,
  ): boolean;
  cancel(environment: string | null, thread: string | null): void;
  openChannels(): void;
}

const bridge =
  Platform.OS === "android" && !T3_CONNECT_INCLUDED
    ? requireOptionalNativeModule<LocalNotifications>("T3AgentNotifications")
    : null;
export const localNotifications = bridge?.post ? bridge : null;

const storeKey = "tailnet-notifications-v1";
const History = Schema.Array(
  Schema.Tuple([
    Schema.String,
    Schema.Struct({
      key: Schema.String,
      at: Schema.Finite,
      posted: Schema.Boolean,
    }),
  ]),
);
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(Schema.Tuple([Schema.String, Schema.String, Schema.NullOr(History)])),
  ),
);
type Grant = { route: string; history: AlertHistory | null };
const grants = new Map<string, Grant>();
export const alertSettingsAtom = Atom.make<ReadonlyMap<string, string>>(new Map()).pipe(
  Atom.keepAlive,
);
export const alertErrorAtom = Atom.make(false).pipe(Atom.keepAlive);
const requests = new Map<string, symbol>();

function publishSettings() {
  registry.set(alertSettingsAtom, new Map([...grants].map(([id, g]) => [id, g.route])));
}
function failClosed() {
  try {
    Storage.removeItemSync(storeKey);
  } catch {
    /* Keep the failure visible until a successful write. */
  }
  requests.clear();
  grants.clear();
  publishSettings();
  registry.set(alertErrorAtom, true);
  localNotifications?.cancel(null, null);
}
function save() {
  try {
    const serialized = JSON.stringify(
      [...grants].map(([id, g]) => [id, g.route, g.history && [...g.history]]),
    );
    Storage.setItemSync(storeKey, serialized);
    if (Storage.getItemSync(storeKey) !== serialized)
      throw new Error("Notification storage unavailable");
    registry.set(alertErrorAtom, false);
    return true;
  } catch {
    failClosed();
    return false;
  }
}

export const liveRouteAtom = Atom.family((id: EnvironmentId) =>
  Atom.make((get) => {
    const catalog = get(environmentCatalog.catalogValueAtom);
    const entry = catalog.entries.get(id);
    if (!catalog.isReady || !entry?.enabled) return null;
    const state = get(environmentCatalog.stateAtom(id));
    if (state._tag !== "Success" || state.value.phase !== "connected") return null;
    const prepared = Option.getOrNull(get(environmentSession.preparedConnectionValueAtom(id)));
    const route = prepared && activeAlertRoute(entry, prepared);
    if (!route) return null;
    const session = get(environmentSession.verifiedSessionAtom(id));
    if (
      !session ||
      !session.auth.sessionId ||
      !sessionGrantsScope(session.auth, AuthOrchestrationReadScope)
    )
      return null;
    return {
      route,
      session: session.key,
      expires: session.auth.expiresAt ? DateTime.toEpochMillis(session.auth.expiresAt) : Infinity,
    };
  }),
);

const readyAtom = Atom.family((id: EnvironmentId) =>
  Atom.make((get) => {
    const source = get(liveRouteAtom(id));
    if (!source) return null;
    const shell = get(environmentShell.stateValueAtom(id));
    if (
      shell.status !== "live" ||
      shell.liveSession !== source.session ||
      Option.isSome(shell.error) ||
      Option.isNone(shell.snapshot)
    )
      return null;
    return { ...source, rows: shell.snapshot.value.threads, removed: shell.removedAt };
  }),
);

function disable(id: string) {
  requests.delete(id);
  grants.delete(id);
  localNotifications?.cancel(id, null);
  save();
  publishSettings();
}

export async function setAlerts(id: EnvironmentId, enabled: boolean) {
  if (!localNotifications) return;
  if (!enabled) return disable(id);
  const live = registry.get(liveRouteAtom(id));
  if (!live) return;
  if (requests.has(id) || grants.has(id)) return;
  const request = Symbol();
  requests.set(id, request);
  try {
    if (Number(Platform.Version) >= 33 && !localNotifications.allowed()) {
      await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
    }
    const current = registry.get(liveRouteAtom(id));
    if (
      requests.get(id) !== request ||
      current?.session !== live.session ||
      current.route.id !== live.route.id ||
      current.expires <= Date.now()
    )
      return;
    if (!localNotifications.allowed()) {
      registry.set(alertErrorAtom, true);
      return;
    }
    grants.set(id, { route: live.route.id, history: null });
    if (save()) publishSettings();
  } catch {
    if (requests.get(id) === request) registry.set(alertErrorAtom, true);
  } finally {
    if (requests.get(id) === request) requests.delete(id);
  }
}

function watchEnvironment(id: EnvironmentId, native: LocalNotifications) {
  let session: symbol | null = null;
  let pendingWakes = new Map<string, PendingWake>();
  let release: ReturnType<typeof setTimeout> | undefined;
  const update = () => {
    clearTimeout(release);
    const grant = grants.get(id);
    const live = registry.get(readyAtom(id));
    if (!grant || !live || live.route.id !== grant.route || live.expires <= Date.now()) {
      if (session !== null) native.cancel(id, null);
      pendingWakes.clear();
      session = null;
      return;
    }
    const key = registry.get(visibleThreadAtom);
    const visible = key ? parseThreadKey(key) : null;
    const result = reconcileAlerts({
      environmentId: id,
      rows: live.rows,
      removed: live.removed,
      previous: grant.history,
      visible: visible?.environmentId === id ? visible.threadId : null,
      now: Date.now(),
      replaying: session !== live.session,
      pendingWakes: session === live.session ? pendingWakes : new Map(),
    });
    pendingWakes = result.wakes;
    if (pendingWakes.size) {
      let due = Infinity;
      for (const wake of pendingWakes.values()) due = Math.min(due, wake.due);
      release = setTimeout(update, Math.max(0, due - Date.now()));
    }
    session = live.session;
    if (!result.changed) return;
    grant.history = result.history;
    if (!save()) return;
    for (const thread of result.cancel) native.cancel(id, thread);
    const scheme = Constants.expoConfig?.scheme;
    let refused = false;
    for (const event of result.posts) {
      if (
        grants.get(id) !== grant ||
        registry.get(readyAtom(id)) !== live ||
        live.expires <= Date.now()
      )
        return;
      if (!native.allowed()) return disable(id);
      const accepted = native.post(
        id,
        event.thread,
        event.kind,
        (Array.isArray(scheme) ? scheme[0] : scheme) ?? runtime.namespace,
        event.grouped,
      );
      if (!accepted) {
        // A muted replacement never overwrites the previous notification for this thread.
        native.cancel(id, event.thread);
        grant.history.set(event.thread, { key: event.key, at: event.at, posted: false });
        refused = true;
      }
    }
    if (refused) save();
  };
  const stopVisible = registry.subscribe(visibleThreadAtom, update);
  const stopLive = registry.subscribe(readyAtom(id), update, { immediate: true });
  return () => {
    clearTimeout(release);
    stopLive();
    stopVisible();
  };
}

export function installTailnetAlerts() {
  const native = localNotifications;
  if (!native) return () => {};
  try {
    const stored = Storage.getItemSync(storeKey);
    if (stored && native.allowed()) {
      for (const [id, route, marks] of decode(stored))
        grants.set(id, { route, history: marks && new Map(marks) });
    } else {
      native.cancel(null, null);
      if (stored) save();
    }
    publishSettings();
  } catch {
    failClosed();
  }
  const watchers = new Map<string, () => void>();
  const sync = () => {
    const catalog = registry.get(environmentCatalog.catalogValueAtom);
    if (!catalog.isReady) return;
    const paired = new Set<string>();
    const allowed = native.allowed();
    for (const [id, entry] of catalog.entries) {
      const grant = grants.get(id);
      if (!allowed || !grant || !alertRoutes(entry).some((r) => r.id === grant.route)) continue;
      paired.add(id);
      if (!watchers.has(id)) {
        const stop = watchEnvironment(id, native);
        if (grants.has(id)) watchers.set(id, stop);
        else stop();
      }
    }
    for (const [id, stop] of watchers)
      if (!paired.has(id)) {
        stop();
        watchers.delete(id);
      }
    let revoked = false;
    for (const id of grants.keys()) {
      if (paired.has(id)) continue;
      native.cancel(id, null);
      grants.delete(id);
      revoked = true;
    }
    if (revoked && save()) publishSettings();
  };
  const unsub = registry.subscribe(environmentCatalog.catalogValueAtom, sync, { immediate: true });
  const changed = registry.subscribe(alertSettingsAtom, sync);
  const resume = subscribeAppActive(sync);
  return () => {
    unsub();
    changed();
    resume();
    requests.clear();
    cancelPendingLink?.();
    for (const stop of watchers.values()) stop();
    grants.clear();
  };
}

let cancelPendingLink: (() => void) | undefined;

// A cold start can receive the intent before either the catalog or its first live shell.
export function consumeTailnetLink(url: string, navigate: (path: string) => void) {
  if (!localNotifications) return false;
  const match = /^([\w+.-]+):\/\/local-alert\/([^/?#]+)\/([^/?#]+)$/.exec(url);
  if (!match) return false;
  cancelPendingLink?.();
  const scheme = Constants.expoConfig?.scheme;
  if (match[1] !== ((Array.isArray(scheme) ? scheme[0] : scheme) ?? runtime.namespace)) return true;
  let environment: string, thread: string;
  try {
    environment = decodeURIComponent(match[2]!);
    thread = decodeURIComponent(match[3]!);
  } catch {
    return true;
  }
  const destination = Atom.make((get) => {
    const catalog = get(environmentCatalog.catalogValueAtom);
    if (!catalog.isReady) return null;
    const id = [...catalog.entries.keys()].find((key) => key === environment);
    const route = get(alertSettingsAtom).get(environment);
    if (!id || !route || !catalog.entries.get(id)?.enabled) return "/";
    const live = get(readyAtom(id));
    if (!live) return null;
    if (
      live.expires <= Date.now() ||
      live.route.id !== route ||
      !live.rows.some((row) => row.id === thread && !row.deletedAt && !row.archivedAt)
    )
      return "/";
    return `/threads/${encodeURIComponent(environment)}/${encodeURIComponent(thread)}`;
  });
  const open = (path: string | null) => {
    if (!path || cancelPendingLink !== cancel) return;
    cancel();
    navigate(localNotifications.allowed() ? path : "/");
  };
  const stop = registry.subscribe(destination, open);
  const timeout = setTimeout(() => open("/"), 10_000);
  const cancel = () => {
    clearTimeout(timeout);
    stop();
    cancelPendingLink = undefined;
  };
  cancelPendingLink = cancel;
  open(registry.get(destination));
  return true;
}
