import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

import { BearerConnectionProfile, type ConnectionRoute } from "./catalog.ts";
import { connectOverRoutes } from "./driver.ts";
import { BearerConnectionTarget, RelayConnectionTarget, SshConnectionTarget } from "./model.ts";
import { linkableMachines } from "../linkRequest.ts";
import { environmentMcpUrl } from "./presentation.ts";
import { connectionRoutes, mergeLearnedRoutes, usableRoutes } from "./routes.ts";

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

const old = address("learned:desk:https://lan.example.com", "lan.example.com", true);
const paired = address("direct", "desk.example.com");
const mixed = { ...saved, alternateRoutes: [old, paired] };

it("preserves dormant learned routes during discovery without borrowing their addresses", () => {
  const refresh = (reported: string[]) =>
    mergeLearnedRoutes({
      entry: mixed,
      activeRoute: paired,
      allowInsecure: false,
      reported: reported.map((httpBaseUrl) => ({ httpBaseUrl })),
    });
  expect(refresh([])).toBeNull();
  const changed = refresh(["https://new.example.com", "https://lan.example.com"]);
  expect(changed).toContainEqual(old);
  expect(changed).toHaveLength(4);
});

it("does not suggest dormant cloud routes for MCP or Peer linking", () => {
  expect(environmentMcpUrl({ entry: mixed, relayHttpBaseUrl: "https://relay.example.com" })).toBe(
    "https://desk.example.com/mcp",
  );
  expect(environmentMcpUrl({ entry: { ...saved, alternateRoutes: [old] } })).toBeNull();
  const machines = linkableMachines({
    environments: [
      {
        environmentId: environment.environmentId,
        entry: mixed,
        connection: { phase: "offline", error: null, traceId: null },
        serverConfig: null,
        refusedRouteIds: [],
      },
    ],
    threadEnvironmentId: null,
    links: [],
    connect: new Map(),
  });
  expect(machines[0]?.urls).toEqual(["https://desk.example.com/"]);
});
