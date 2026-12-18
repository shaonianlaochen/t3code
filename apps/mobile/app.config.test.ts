import { afterEach, expect, it, vi } from "vite-plus/test";
// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ APP_VARIANT: process.env.APP_VARIANT }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "io.github.shaonianlaochen.workbench"],
  ["development", "io.github.shaonianlaochen.workbench.dev"],
  ["preview", "io.github.shaonianlaochen.workbench.preview"],
  ["production", "io.github.shaonianlaochen.workbench"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  expect(config.android?.intentFilters).toEqual([]);
  expect(config.plugins).toContainEqual(["expo-dev-client", { addGeneratedScheme: false }]);
  expect(config.scheme).toBe(
    value === "development" ? "slwb-dev" : value === "preview" ? "slwb-preview" : "slwb",
  );
  expect(config.updates).toEqual({ enabled: false });
  expect(config.owner).toBeUndefined();
  expect(config.android?.googleServicesFile).toBeUndefined();
  expect(config.icon).toBeUndefined();
  expect(config.ios?.icon).toBeUndefined();
  expect(config.ios?.appleTeamId).toBeUndefined();
  expect(config.web?.favicon).toBeUndefined();
  expect(config.android?.adaptiveIcon).toBeUndefined();
  expect(config.platforms).toEqual(["android"]);
});

it("uses local notifications without hosted associations, OTA or cloud fallback", async () => {
  const config = await loadConfig("preview");
  expect(config.android?.package).toBe("io.github.shaonianlaochen.workbench.preview");
  expect(config.plugins).toContain("./plugins/withTailnetNotifications.cjs");
  expect(config.updates).toEqual({ enabled: false });
  expect(JSON.stringify(config)).not.toMatch(/app\.t3\.codes|u\.expo\.dev|axiom\.co/);
  expect(config.extra).toEqual({
    appVariant: "preview",
    iosPersonalTeamBuild: false,
    observability: { tracesUrl: null, tracesDataset: null, tracesToken: null },
  });
});
