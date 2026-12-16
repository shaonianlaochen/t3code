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
