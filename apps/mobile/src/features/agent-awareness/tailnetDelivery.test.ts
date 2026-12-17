import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  BearerConnectionTarget,
  BearerConnectionProfile,
} from "@t3tools/client-runtime/connection";
import { AuthOrchestrationReadScope, EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { v2ThreadShell as base } from "../../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";
import { appAtomRegistry as registry } from "../../state/atom-registry";

const id = EnvironmentId.make("lab");
const target = new BearerConnectionTarget({
  environmentId: id,
  connectionId: "lab-1",
  label: "Lab",
});
const profile = new BearerConnectionProfile({
  environmentId: id,
  connectionId: target.connectionId,
  label: target.label,
  httpBaseUrl: "https://lab.ts.net/",
  wsBaseUrl: "wss://lab.ts.net/",
});
const entry = { target, enabled: true, profile: Option.some(profile) };
const catalog = { isReady: true, entries: new Map([[id, entry]]) };
const catalogValueAtom = Atom.make(catalog).pipe(Atom.keepAlive);
const connected = Atom.make({ _tag: "Success", value: { phase: "connected" } });
const prepared = Atom.make(
  Option.some({
    target,
    environmentId: id,
    httpBaseUrl: profile.httpBaseUrl,
    socketUrl: "wss://lab.ts.net/ws?wsTicket=fake",
    httpAuthorization: { _tag: "Bearer", token: "test" },
  }),
);
const session = Symbol();
const auth = { authenticated: true, sessionId: "test", permissions: [AuthOrchestrationReadScope] };
const verified = Atom.make({ key: session, auth }).pipe(Atom.keepAlive);
const visible = Atom.make<string | null>(null);
function snapshot(
  n: number,
  status = "live",
  liveSession = session,
  ids = [base.id],
  wake = false,
) {
  const threads = ids.map((thread) => ({
    ...base,
    id: thread,
    status: "completed",
    latestRunBackgroundWake: wake,
    latestRunId: RunId.make("r" + n),
    latestRunCompletedAt: DateTime.makeUnsafe(1781913600000 + n * 1000),
  }));
  return {
    status,
    liveSession,
    error: Option.none(),
    snapshot: Option.some({ threads }),
    removedAt: new Map(),
  };
}
const shell = Atom.make(snapshot(1)).pipe(Atom.keepAlive);
let stored: string | null = null;
const native = { post: vi.fn(), cancel: vi.fn(), allowed: vi.fn(() => true) };
const request = vi.fn<() => Promise<void>>();
const write = vi.fn((_key: string, value: string) => {
  stored = value;
});
vi.mock("@t3tools/shared/connectBuild", () => import("./localBuild"));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => native }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { scheme: "t3code" } } }));
vi.mock("react-native", () => ({
  Platform: { OS: "android", Version: 35 },
  PermissionsAndroid: { request, PERMISSIONS: { POST_NOTIFICATIONS: "test" } },
}));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItemSync: () => stored,
    setItemSync: write,
    removeItemSync: () => {
      stored = null;
    },
  },
}));
vi.mock("../../lib/appState", () => ({ subscribeAppActive: () => () => {} }));
vi.mock("../../connection/catalog", () => ({
  environmentCatalog: { catalogValueAtom, stateAtom: () => connected },
}));
vi.mock("../../state/session", () => ({
  environmentSession: {
    preparedConnectionValueAtom: () => prepared,
    verifiedSessionAtom: () => verified,
  },
}));
vi.mock("../../state/shell", () => ({ environmentShell: { stateValueAtom: () => shell } }));
vi.mock("../../state/visibleThread", () => ({ visibleThreadAtom: visible }));
const { installTailnetAlerts, setAlerts, consumeTailnetLink, alertSettingsAtom, alertErrorAtom } =
  await import("./tailnetDelivery");
let stop: () => void;
beforeEach(() => {
  vi.clearAllMocks();
  native.allowed.mockReturnValue(true);
  stored = null;
  registry.set(catalogValueAtom, catalog);
  registry.set(verified, { key: session, auth });
  registry.set(shell, snapshot(1));
  registry.set(visible, null);
  stop = installTailnetAlerts();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

it("only delivers after live authentication, persists the latest unread event and groups replay", async () => {
  await setAlerts(id, true);
  expect(registry.get(alertSettingsAtom).has(id)).toBe(true);
  registry.set(shell, snapshot(2, "cached"));
  registry.set(shell, snapshot(3, "synchronizing"));
  registry.set(shell, snapshot(4, "live", Symbol()));
  expect(native.post).not.toHaveBeenCalled();
  registry.set(shell, snapshot(5, "live", session, [base.id, ThreadId.make("second")]));
  expect(native.post).toHaveBeenCalledTimes(2);
  expect(native.post).toHaveBeenCalledWith(id, base.id, "completed", "t3code", true);
  stop();
  stop = installTailnetAlerts();
  registry.set(shell, snapshot(5));
  expect(native.post).toHaveBeenCalledTimes(2);
  registry.set(visible, id + "\u0000" + base.id);
  registry.set(shell, snapshot(6));
  registry.set(visible, null);
  registry.set(shell, snapshot(7));
  expect(native.post).toHaveBeenCalledTimes(3);
  expect(native.post).toHaveBeenLastCalledWith(id, base.id, "completed", "t3code", false);
  registry.set(verified, { key: session, auth: { ...auth, permissions: [] } });
  registry.set(shell, snapshot(8));
  expect(native.post).toHaveBeenCalledTimes(3);
  registry.set(catalogValueAtom, { isReady: true, entries: new Map() });
  expect(registry.get(alertSettingsAtom).size).toBe(0);
  expect(stored).toBe("[]");
});

it("ignores a late grant, permission denial and revocation", async () => {
  native.allowed.mockReturnValue(false);
  const prompt = Promise.withResolvers<void>();
  request.mockReturnValueOnce(prompt.promise);
  const pending = setAlerts(id, true);
  expect(request).toHaveBeenCalledOnce();
  await setAlerts(id, false);
  native.allowed.mockReturnValue(true);
  prompt.resolve();
  await pending;
  expect(registry.get(alertSettingsAtom).size).toBe(0);
  native.allowed.mockReturnValue(false);
  await setAlerts(id, true);
  expect(registry.get(alertSettingsAtom).size).toBe(0);
  native.allowed.mockReturnValue(true);
  await setAlerts(id, true);
  native.allowed.mockReturnValue(false);
  registry.set(shell, snapshot(2));
  expect(native.post).not.toHaveBeenCalled();
  expect(registry.get(alertSettingsAtom).size).toBe(0);
});

it("fails closed on corrupt history or silent storage failure", async () => {
  stop();
  stored = "invalid";
  stop = installTailnetAlerts();
  expect(registry.get(alertErrorAtom)).toBe(true);
  await setAlerts(id, true);
  write.mockImplementationOnce(() => {});
  registry.set(shell, snapshot(2));
  expect(native.post).not.toHaveBeenCalled();
  expect(registry.get(alertSettingsAtom).size).toBe(0);
  expect(stored).toBeNull();
});

it("waits for a current snapshot on a cold tap, and falls back on revoked or stale links", async () => {
  vi.useFakeTimers();
  await setAlerts(id, true);
  stop();
  registry.set(catalogValueAtom, { isReady: false, entries: new Map() });
  registry.set(shell, snapshot(2, "cached"));
  stop = installTailnetAlerts();
  const open = vi.fn();
  const link = "t3code://local-alert/lab/" + encodeURIComponent(base.id);
  expect(consumeTailnetLink(link, open)).toBe(true);
  registry.set(catalogValueAtom, catalog);
  expect(open).not.toHaveBeenCalled();
  registry.set(shell, snapshot(2));
  expect(open).toHaveBeenCalledExactlyOnceWith("/threads/lab/" + encodeURIComponent(base.id));
  consumeTailnetLink("t3code://local-alert/lab/missing", open);
  expect(open).toHaveBeenLastCalledWith("/");
  registry.set(shell, snapshot(2, "cached"));
  consumeTailnetLink(link, open);
  vi.advanceTimersByTime(10001);
  expect(open).toHaveBeenCalledTimes(3);
  await setAlerts(id, false);
  consumeTailnetLink(link, open);
  expect(open).toHaveBeenCalledTimes(4);
  expect(open).toHaveBeenLastCalledWith("/");
  expect(consumeTailnetLink("t3code://auth/codex", open)).toBe(false);
});

it("confirms a background completion once, and drops superseded or disconnected wakes", async () => {
  vi.useFakeTimers();
  await setAlerts(id, true);
  const wake = (n: number) => snapshot(n, "live", session, [base.id], true);
  registry.set(shell, wake(2));
  vi.advanceTimersByTime(3000);
  registry.set(shell, wake(3));
  vi.advanceTimersByTime(3000);
  expect(native.post).not.toHaveBeenCalled();
  vi.advanceTimersByTime(2000);
  expect(native.post).toHaveBeenCalledOnce();
  registry.set(shell, wake(4));
  registry.set(shell, snapshot(4, "cached"));
  vi.advanceTimersByTime(5000);
  expect(native.post).toHaveBeenCalledOnce();
});
