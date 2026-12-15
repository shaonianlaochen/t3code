import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const configureMock = vi.fn();
const dispatchEventsMock = vi.fn(async () => undefined);
const reportErrorMock = vi.fn();
let loadPreferencesImpl: () => Promise<{
  readonly crashReportsEnabled?: boolean;
}> = async () => ({});

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {
        relay: { url: "https://relay.example.test" },
        appVariant: "production",
      },
    },
  },
}));

vi.mock("expo-observe", () => ({
  Observe: {
    configure: configureMock,
    dispatchEvents: dispatchEventsMock,
    reportError: reportErrorMock,
  },
}));

vi.mock("../../persistence/imperative", () => ({
  loadPreferences: () => loadPreferencesImpl(),
}));

describe("mobile observe crash reporting fail-closed behavior", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("__DEV__", false);
    configureMock.mockClear();
    dispatchEventsMock.mockClear();
    reportErrorMock.mockClear();
    loadPreferencesImpl = async () => ({});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("synchronously disables dispatching at startup before preferences resolve", async () => {
    let resolvePrefs!: (value: { readonly crashReportsEnabled?: boolean }) => void;
    const pendingPreferences = new Promise<{ readonly crashReportsEnabled?: boolean }>(
      (resolve) => {
        resolvePrefs = resolve;
      },
    );
    loadPreferencesImpl = () => pendingPreferences;

    await import("./observe");
    // Before loadPreferences resolves, Observe.configure must already have turned dispatching off
    // so a stale native setting from a previous launch cannot send unapproved reports.
    expect(configureMock).toHaveBeenCalledWith({
      dispatchingEnabled: false,
      environment: "production",
    });
    expect(dispatchEventsMock).not.toHaveBeenCalled();

    resolvePrefs({});
    await vi.waitFor(() => {
      expect(configureMock).toHaveBeenCalledTimes(2);
    });
    expect(configureMock).toHaveBeenLastCalledWith({
      dispatchingEnabled: false,
      environment: "production",
    });
  });

  it("fails closed when reading saved preferences rejects", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    loadPreferencesImpl = async () => {
      throw new Error("storage unreadable");
    };

    try {
      await import("./observe");
      await vi.waitFor(() => {
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(configureMock).toHaveBeenCalledTimes(2);
      });
      expect(configureMock).toHaveBeenLastCalledWith({
        dispatchingEnabled: false,
        environment: "production",
      });
      expect(dispatchEventsMock).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("enables dispatching only when crashReportsEnabled is explicitly true", async () => {
    loadPreferencesImpl = async () => ({ crashReportsEnabled: true });

    await import("./observe");
    await vi.waitFor(() => {
      expect(dispatchEventsMock).toHaveBeenCalledTimes(1);
      expect(configureMock).toHaveBeenLastCalledWith({
        dispatchingEnabled: true,
        environment: "production",
      });
    });
  });
});
