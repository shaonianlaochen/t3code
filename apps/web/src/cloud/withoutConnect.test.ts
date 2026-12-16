import { createAdvertisedEndpoint } from "@t3tools/shared/advertisedEndpoint";
import { resolveAdvertisedEndpointPairingUrl } from "../components/settings/ConnectionsSettings.logic";
import { resolveHostedPairingUrl } from "../components/settings/pairingUrls";
import { expect, it, vi } from "vite-plus/test";
import { hasCloudPublicConfig, resolveRelayTracingConfig } from "./publicConfig.ts";

vi.mock("@t3tools/shared/connectBuild", () => ({ T3_CONNECT_INCLUDED: false }));

it("ignores legacy Clerk, relay and tracing settings", () => {
  vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "pk_test_example");
  vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "t3-relay");
  vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test");
  vi.stubEnv("VITE_RELAY_OTLP_TRACES_URL", "https://relay.example.test/traces");
  vi.stubEnv("VITE_RELAY_OTLP_TRACES_DATASET", "test");
  vi.stubEnv("VITE_RELAY_OTLP_TRACES_TOKEN", "example");
  try {
    expect(hasCloudPublicConfig()).toBe(false);
    expect(resolveRelayTracingConfig()).toBeNull();
  } finally {
    vi.unstubAllEnvs();
  }
});

it("keeps Tailscale HTTPS QR and copy links on the advertised origin", () => {
  const httpBaseUrl = "https://desk.example.ts.net:4443";
  const endpoint = createAdvertisedEndpoint({
    id: "tailscale-magicdns:" + httpBaseUrl,
    label: "Tailscale HTTPS",
    provider: { id: "tailscale", label: "Tailscale", kind: "private-network", isAddon: true },
    httpBaseUrl,
    reachability: "private-network",
    source: "desktop-addon",
    hostedHttpsCompatibility: "compatible",
  });
  expect(endpoint.compatibility.hostedHttpsApp).toBe("compatible");
  expect(resolveHostedPairingUrl(httpBaseUrl, "PAIRCODE")).toBeNull();
  expect(resolveAdvertisedEndpointPairingUrl(endpoint, "PAIRCODE")).toBe(
    httpBaseUrl + "/pair#token=PAIRCODE",
  );
});
