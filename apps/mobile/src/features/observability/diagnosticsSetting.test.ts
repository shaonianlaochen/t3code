import { beforeEach, expect, it, vi } from "vite-plus/test";

const load = vi.hoisted(() => vi.fn<() => Promise<{ connectionTracesEnabled?: boolean }>>());
vi.mock("../../persistence/imperative", () => ({ loadPreferences: load }));

beforeEach(() => {
  vi.resetModules();
  load.mockReset().mockResolvedValue({});
});

it("ignores a late startup grant after a failed opt-out", async () => {
  const pending = Promise.withResolvers<{ connectionTracesEnabled: boolean }>();
  load.mockReturnValue(pending.promise);
  const setting = await import("./diagnosticsSetting");
  await vi.waitFor(() => expect(load).toHaveBeenCalled());
  await setting.saveConnectionTracesPreference(false, async () => ({ _tag: "Failure" }));
  pending.resolve({ connectionTracesEnabled: true });
  await vi.dynamicImportSettled();
  expect(setting.connectionTracesEnabled()).toBe(false);
});

it("keeps a failed revocation off even when an older enable completes later", async () => {
  load.mockResolvedValue({ connectionTracesEnabled: true });
  const setting = await import("./diagnosticsSetting");
  await vi.dynamicImportSettled();
  expect(setting.connectionTracesEnabled()).toBe(true);
  const pending = Promise.withResolvers<{ _tag: "Success" }>();
  const enable = setting.saveConnectionTracesPreference(true, () => pending.promise);
  const disable = setting.saveConnectionTracesPreference(false, async () => ({ _tag: "Failure" }));
  expect(setting.connectionTracesEnabled()).toBe(false);
  expect(await disable).toBe(false);
  pending.resolve({ _tag: "Success" });
  await enable;
  expect(setting.connectionTracesEnabled()).toBe(false);
});

it("enables only after an explicit successful save and stops on rejected opt-out", async () => {
  const setting = await import("./diagnosticsSetting");
  await vi.dynamicImportSettled();
  expect(setting.connectionTracesEnabled()).toBe(false);
  const pending = Promise.withResolvers<{ _tag: "Success" }>();
  const enable = setting.saveConnectionTracesPreference(true, () => pending.promise);
  expect(setting.connectionTracesEnabled()).toBe(false);
  pending.resolve({ _tag: "Success" });
  expect(await enable).toBe(true);
  expect(setting.connectionTracesEnabled()).toBe(true);
  expect(
    await setting.saveConnectionTracesPreference(false, async () => {
      throw new Error("locked");
    }),
  ).toBe(false);
  expect(setting.connectionTracesEnabled()).toBe(false);
});
