import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

import { BearerConnectionProfile, type ConnectionRoute } from "./catalog.ts";
import { connectOverRoutes } from "./driver.ts";
import { BearerConnectionTarget, RelayConnectionTarget, SshConnectionTarget } from "./model.ts";
import { connectionRoutes, usableRoutes } from "./routes.ts";

vi.mock("@t3tools/shared/connectBuild", () => ({
  T3_CONNECT_INCLUDED: false,
}));

const environment = { environmentId: EnvironmentId.make("desk"), label: "Desk" };
const saved = {
  target: new RelayConnectionTarget(environment),
  profile: Option.none(),
  enabled: true,
};
const address = (connectionId: string, hostname: string, cloud = false): ConnectionRoute => ({
  target: new BearerConnectionTarget({ ...environment, connectionId }),
  profile: Option.some(
    new BearerConnectionProfile({
      ...environment,
      connectionId,
      httpBaseUrl: `https://${hostname}/`,
      wsBaseUrl: `wss://${hostname}/`,
      ...(cloud ? { learned: true, authorization: "t3-connect" as const } : {}),
    }),
  ),
});

it("keeps paired, Tailscale and SSH routes without rewriting a mixed catalog", () => {
  const direct = address("direct", "desk.example.com");
  const tailnet = address("tailnet", "desk.tail123.ts.net");
  const ssh = {
    target: new SshConnectionTarget({ ...environment, connectionId: "ssh" }),
    profile: Option.none(),
  };
  const learned = address("learned:desk:https://lan.example.com", "lan.example.com", true);
  const mixed = { ...saved, alternateRoutes: [learned, direct, tailnet, ssh] };
  expect(usableRoutes(mixed)).toEqual([direct, tailnet, ssh]);
  expect(connectionRoutes(mixed)).toEqual([
    { target: saved.target, profile: saved.profile },
    learned,
    direct,
    tailnet,
    ssh,
  ]);
});

it.effect("asks to pair again without probing or connecting cloud-only routes", () =>
  Effect.gen(function* () {
    const failure = yield* connectOverRoutes(
      { ...saved, alternateRoutes: [address("old", "private.example.com", true)] },
      () => Effect.die("unexpected probe"),
      () => Effect.die("unexpected connection"),
    ).pipe(Effect.scoped, Effect.flip);
    expect(failure.reason).toBe("configuration");
    expect(failure.detail).toMatch(/pair/i);
  }),
);
