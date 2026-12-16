import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";
import { MobileDatabase, MobileDatabaseError, type StoredPreferencesJson } from "./mobile-database";
import * as Preferences from "./mobile-preferences";
import { MobileSecureStorage, MobileSecureStorageError } from "./mobile-secure-storage";

vi.mock("expo-secure-store", () => ({}));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));

const record = (enabled: boolean, updatedAt: number) => ({
  payload: JSON.stringify({ connectionTracesEnabled: enabled, language: "zh" }),
  updatedAt,
});

function fixture() {
  const state = {
    database: record(true, 1) as StoredPreferencesJson,
    fallback: null as string | null,
    failRead: false,
    failWrite: false,
    failSecureRead: false,
  };
  const unavailable = Effect.fail(new MobileDatabaseError({ operation: "open", cause: "offline" }));
  const database = MobileDatabase.of({
    loadCache: () => unavailable,
    listCache: () => unavailable,
    saveCache: () => unavailable,
    removeCache: () => unavailable,
    clearCacheKind: () => unavailable,
    clearEnvironmentCache: () => unavailable,
    clearAllCaches: unavailable,
    inspectCaches: unavailable,
    loadPreferencesJson: Effect.suspend(() =>
      state.failRead ? unavailable : Effect.succeedSome(state.database),
    ),
    savePreferencesJson: (payload, updatedAt) =>
      state.failWrite
        ? unavailable
        : Effect.sync(() => {
            state.database = { payload, updatedAt };
          }),
  });
  const secure = MobileSecureStorage.of({
    getItem: (key) =>
      state.failSecureRead
        ? Effect.fail(new MobileSecureStorageError({ operation: "read", key, cause: "locked" }))
        : Effect.succeed(key.endsWith(".fallback") ? state.fallback : null),
    setItem: (_, value) =>
      Effect.sync(() => {
        state.fallback = value;
      }),
    removeItem: () =>
      Effect.sync(() => {
        state.fallback = null;
      }),
  });
  const layer = Preferences.layer.pipe(
    Layer.provide(Layer.succeed(MobileDatabase, database)),
    Layer.provide(Layer.succeed(MobileSecureStorage, secure)),
  );
  return { state, layer };
}

it.effect.each([
  "missing fallback",
  "locked fallback",
  "database offline",
  "invalid database",
  "invalid fallback",
  "tied revocation",
] as const)("never imports old trace consent into restored preferences (%s)", (scenario) => {
  const { state, layer } = fixture();
  state.failRead = scenario === "database offline";
  state.failSecureRead = scenario === "locked fallback";
  if (scenario === "invalid database") state.database = { payload: "[]", updatedAt: 2 };
  state.fallback =
    scenario === "invalid fallback"
      ? "{}"
      : scenario === "missing fallback"
        ? null
        : JSON.stringify(record(scenario !== "tied revocation", 1));
  return Effect.gen(function* () {
    const store = yield* Preferences.MobilePreferencesStore;
    expect(yield* store.load).toEqual({ language: "zh" });
    state.failWrite = true;
    yield* store.savePatch({ language: "en" });
    state.failSecureRead = false;
    state.failRead = false;
    state.failWrite = false;
    expect(yield* store.load).toEqual({ language: "en" });
    expect(JSON.parse(state.database.payload)).toEqual({ language: "en" });
  }).pipe(Effect.provide(layer));
});
