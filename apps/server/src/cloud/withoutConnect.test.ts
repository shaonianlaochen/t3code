import { expect, it } from "@effect/vitest";
import { afterAll, vi } from "vite-plus/test";
import { hasCloudPublicConfig, resolveRelayClientTracingConfig } from "./publicConfig.ts";
import { allowedFor } from "./relayTracing.ts";

vi.hoisted(() => {
  vi.stubEnv("T3CODE_RELAY_URL", "https://relay.example.test");
  vi.stubEnv("T3CODE_CLERK_PUBLISHABLE_KEY", "pk_test_example");
  vi.stubEnv("T3CODE_CLERK_CLI_OAUTH_CLIENT_ID", "test");
});
afterAll(() => {
  vi.unstubAllEnvs();
});
vi.mock("@t3tools/shared/connectBuild", () => ({ T3_CONNECT_INCLUDED: false }));

it("ignores existing Connect and relay tracing configuration", () => {
  const env = {
    T3CODE_TELEMETRY_ENABLED: "true",
    T3CODE_RELAY_CLIENT_OTLP_TRACES_URL: "https://relay.example.test/traces",
    T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET: "test",
    T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN: "example",
  };
  expect(hasCloudPublicConfig).toBe(false);
  expect(allowedFor(env, undefined)).toBe(false);
  expect(resolveRelayClientTracingConfig(env)).toBeNull();
});
