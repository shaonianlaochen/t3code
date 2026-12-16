// @effect-diagnostics nodeBuiltinImport:off -- NodeHttpServer.layer requires a native server factory.
import * as NodeHttp from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { FetchHttpClient, HttpRouter } from "effect/http";
import manifest from "../package.json" with { type: "json" };
import { settingsFromToml } from "./config.ts";
import { runtime } from "./runtime.ts";

export const command = Command.make(
  "assistant-harness",
  {
    config: Flag.String("config"),
    directory: Flag.String("data-dir"),
    port: Flag.Int("port").pipe(
      Flag.withSchema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65535 }))),
      Flag.withDefault(8787),
    ),
  },
  Effect.fn("Harness.start")(function* ({ config, directory, port }) {
    const fs = yield* FileSystem.FileSystem;
    const settings = yield* settingsFromToml(yield* fs.readFileString(config));
    const token = yield* Config.Redacted("HARNESS_LOCAL_TOKEN");
    const key =
      settings.chat.provider === "openai"
        ? yield* Config.Redacted("HARNESS_OPENAI_API_KEY")
        : undefined;
    const api = yield* runtime(settings, directory, token, key);
    return yield* HttpRouter.serve(api, { disableLogger: true }).pipe(
      Layer.provide(NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port })),
      Layer.launch,
    );
  }, Effect.scoped),
);

if (import.meta.main) {
  process.umask(0o077);
  Command.run(command, { version: manifest.version }).pipe(
    Effect.provide(
      Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto, FetchHttpClient.layer),
    ),
    NodeRuntime.runMain,
  );
}
