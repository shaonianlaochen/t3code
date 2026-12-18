import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { T3_CONNECT_INCLUDED } from "@t3tools/shared/connectBuild";
import * as RelayClient from "@t3tools/shared/relayClient";
import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as NpmRelease from "./npmRelease.ts";
import { resolveServerSelfUpdateCapability } from "./selfUpdate.ts";

it("does not advertise installation even behind a desktop or service launcher", () => {
  expect(T3_CONNECT_INCLUDED).toBe(false);
  for (const desktopManaged of [true, false])
    expect(resolveServerSelfUpdateCapability({ desktopManaged, launcherManaged: true })).toBeNull();
});

it.effect("keeps both npm and its registry fallback idle", () =>
  Effect.gen(function* () {
    const service = yield* NpmRelease.make().pipe(
      Effect.provide(NodeServices.layer),
      Effect.provideService(ProcessRunner.ProcessRunner, {
        run: () => Effect.die("unexpected npm lookup"),
      }),
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("unexpected HTTP lookup")),
      ),
    );
    for (const spec of ["nightly", "latest", "1.2.3"])
      expect(yield* service.get({ spec })).toBeNull();
  }),
);

it.effect("cannot install or prune a connector in an independent build", () =>
  Effect.gen(function* () {
    const relay = yield* RelayClient.RelayClient;
    expect((yield* relay.resolve).status).toBe("missing");
    expect((yield* Effect.flip(relay.install)).message).toContain("unavailable");
    yield* relay.pruneManagedVersions;
  }).pipe(
    Effect.provide(RelayClient.layerCloudflared({ baseDir: "/unused" })),
    Effect.provide([NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer]),
  ),
);

it.effect("keeps all model discovery paths on the bundled catalogue", () =>
  Effect.gen(function* () {
    const manifest = yield* ModelManifest.ModelManifest;
    const current = yield* manifest.current;
    yield* manifest.refreshInBackground;
    for (const refresh of [manifest.refresh, manifest.forceRefresh, manifest.refreshOnDemand])
      expect(yield* refresh).toBe(current);
  }).pipe(
    Effect.provide(ModelManifest.layer),
    Effect.provide([
      ServerConfig.layerTest(process.cwd(), { prefix: "bundled-catalogue" }),
      ServerSettings.layerTest({}),
    ]),
    Effect.provide([NodeServices.layer, FetchHttpClient.layer]),
  ),
);
