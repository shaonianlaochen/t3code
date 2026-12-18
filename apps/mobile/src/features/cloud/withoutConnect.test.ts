import { expect, it, vi } from "vite-plus/test";
import { resolveCloudPublicConfig } from "./publicConfig";
import { cloudAccountService, deactivateCloudRelayAccount } from "./cloudAccountService";

vi.mock("@t3tools/shared/connectBuild", () => ({ T3_CONNECT_INCLUDED: false }));
vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {
        clerk: { publishableKey: "pk_test_example", jwtTemplate: "relay" },
        relay: { url: "https://relay.example.test" },
      },
    },
  },
}));
vi.mock("@clerk/expo", () => ({ ClerkProvider: vi.fn(), getClerkInstance: vi.fn() }));
vi.mock("@clerk/expo/token-cache", () => ({ tokenCache: {} }));
vi.mock("./cloudAccountService", () => ({
  cloudAccountService: { attach: vi.fn() },
  deactivateCloudRelayAccount: vi.fn(),
}));

it("leaves device registration and activities intact when Connect is absent", async () => {
  await import("./CloudAuthProvider");
  expect(resolveCloudPublicConfig().relay.url).toBeNull();
  expect(cloudAccountService.attach).not.toHaveBeenCalled();
  expect(deactivateCloudRelayAccount).not.toHaveBeenCalled();
});

it("keeps a configured HTTPS diagnostic receiver separate from Connect", () => {
  const observability = {
    tracesUrl: "https://collector.example.test/v1/traces",
    tracesDataset: "test",
    tracesToken: "example",
  };
  expect(resolveCloudPublicConfig({ observability }).observability).toEqual(observability);
  expect(
    resolveCloudPublicConfig({
      observability: { ...observability, tracesUrl: "http://collector.example.test" },
    }).observability.tracesUrl,
  ).toBeNull();
  expect(resolveCloudPublicConfig().observability.tracesUrl).toBeNull();
});
