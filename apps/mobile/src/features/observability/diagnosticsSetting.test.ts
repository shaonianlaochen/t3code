import { beforeEach, it, expect, vi } from "vite-plus/test";

const storage = vi.hoisted(() => ({
  value: null as string | null,
  getItemAsync: vi.fn<() => Promise<string | null>>(),
  setItemAsync: vi.fn<(key: string, value: string) => Promise<void>>(),
  deleteItemAsync: vi.fn<() => Promise<void>>(),
}));
vi.mock("expo-secure-store", () => storage);
const load = async () => {
  vi.resetModules();
  const setting = await import("./diagnosticsSetting");
  await vi.dynamicImportSettled();
  return setting;
};

beforeEach(() => {
  storage.value = null;
  storage.getItemAsync.mockReset().mockImplementation(async () => storage.value);
  storage.setItemAsync.mockReset().mockImplementation(async (_, value) => {
    storage.value = value;
  });
  storage.deleteItemAsync.mockReset().mockImplementation(async () => {
    storage.value = null;
  });
});

it("shares opt-in and revocation across switches, exports and restarts", async () => {
  const setting = await load();
  const first = vi.fn(),
    second = vi.fn();
  const unsubscribe = setting.subscribeToTraceConsent(first);
  setting.subscribeToTraceConsent(second);
  expect(setting.connectionTracesEnabled()).toBe(false);
  await setting.saveConnectionTracesPreference(true);
  expect(setting.traceConsent()).toBe("on");
  expect(setting.connectionTracesEnabled()).toBe(true);
  expect(first).toHaveBeenCalled();
  expect(second).toHaveBeenCalled();
  unsubscribe();
  first.mockClear();
  await setting.saveConnectionTracesPreference(false);
  expect(first).not.toHaveBeenCalled();
  expect(setting.connectionTracesEnabled()).toBe(false);
  expect((await load()).connectionTracesEnabled()).toBe(false);
});

it("never restores a grant from missing, corrupt or unreadable storage", async () => {
  const setting = await load();
  await setting.saveConnectionTracesPreference(true);
  expect((await load()).connectionTracesEnabled()).toBe(true);
  storage.getItemAsync.mockRejectedValueOnce(new Error("unavailable"));
  expect((await load()).connectionTracesEnabled()).toBe(false);
  storage.value = null;
  expect((await load()).connectionTracesEnabled()).toBe(false);
  storage.value = "invalid";
  expect((await load()).connectionTracesEnabled()).toBe(false);
});

it("ignores a late startup grant after opt-out", async () => {
  await (await load()).saveConnectionTracesPreference(true);
  const previous = storage.value;
  const pending = Promise.withResolvers<string | null>();
  storage.getItemAsync.mockReturnValueOnce(pending.promise);
  vi.resetModules();
  const setting = await import("./diagnosticsSetting");
  await setting.saveConnectionTracesPreference(false);
  pending.resolve(previous);
  await vi.dynamicImportSettled();
  expect(setting.connectionTracesEnabled()).toBe(false);
});

it("serializes overlapping writes and does not enable before confirmation", async () => {
  const setting = await load();
  const pending = Promise.withResolvers<void>();
  storage.setItemAsync.mockImplementationOnce(async (_, value) => {
    await pending.promise;
    storage.value = value;
  });
  const enable = setting.saveConnectionTracesPreference(true);
  expect(setting.connectionTracesEnabled()).toBe(false);
  const disable = setting.saveConnectionTracesPreference(false);
  pending.resolve();
  await enable;
  expect(setting.connectionTracesEnabled()).toBe(false);
  await disable;
  expect((await load()).connectionTracesEnabled()).toBe(false);
});

it("detects silent writes and keeps failed revocations off until retried", async () => {
  const setting = await load();
  storage.setItemAsync.mockResolvedValueOnce(undefined);
  await setting.saveConnectionTracesPreference(true);
  expect(setting.traceConsent()).toBe("enableFailed");
  expect(setting.connectionTracesEnabled()).toBe(false);
  await setting.saveConnectionTracesPreference(true);
  expect(setting.connectionTracesEnabled()).toBe(true);
  storage.deleteItemAsync.mockRejectedValueOnce(new Error("locked"));
  const revoke = setting.saveConnectionTracesPreference(false);
  expect(setting.connectionTracesEnabled()).toBe(false);
  await revoke;
  expect(setting.traceConsent()).toBe("disableFailed");
  storage.deleteItemAsync.mockResolvedValueOnce(undefined);
  await setting.saveConnectionTracesPreference(false);
  expect(setting.traceConsent()).toBe("disableFailed");
  await setting.saveConnectionTracesPreference(false);
  expect(setting.traceConsent()).toBe("off");
  expect((await load()).connectionTracesEnabled()).toBe(false);
});
