import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command } from "effect/cli";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import manifest from "../package.json" with { type: "json" };

const server = Effect.fn("Demo.server")(function* (directory: string) {
  const path = yield* Path.Path;
  const spawn = yield* ChildProcessSpawner.ChildProcessSpawner;
  const token = SecureRandom.uuidV4Unsafe();
  const child = yield* spawn.spawn(
    ChildProcess.make(
      process.execPath,
      [
        path.join(import.meta.dirname, "bin.mjs"),
        "--config",
        path.join(import.meta.dirname, "examples/mock.toml"),
        "--data-dir",
        directory,
        "--port",
        "0",
      ],
      { env: { HARNESS_LOCAL_TOKEN: token }, extendEnv: false, stderr: "inherit" },
    ),
  );
  const address = yield* child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.map((line) => line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]),
    Stream.filter((url) => url !== undefined),
    Stream.runHead,
    Effect.timeout("15 seconds"),
  );
  if (Option.isNone(address)) return yield* Effect.fail("runtime did not start");
  const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
  return Effect.fn("Demo.call")(function* (route: string, body?: unknown) {
    const url = address.value + "/v1/" + route;
    const request = body
      ? yield* HttpClientRequest.bodyJson(HttpClientRequest.post(url), body)
      : HttpClientRequest.get(url);
    const response = yield* client.execute(HttpClientRequest.bearerToken(request, token));
    return yield* response.json;
  });
});

const id = Schema.Struct({ id: Schema.String });
const decodePersonas = Schema.decodeUnknownEffect(Schema.NonEmptyArray(id));
const decodeSession = Schema.decodeUnknownEffect(id);
const decodeHistory = Schema.decodeUnknownEffect(
  Schema.Struct({ turns: Schema.Array(Schema.Unknown) }),
);
const reply = Schema.decodeUnknownEffect(Schema.Struct({ assistant_text: Schema.String }));
const usage = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      provider: Schema.Literal("mock"),
      completed: Schema.Literal(2),
      turns: Schema.Literal(2),
      metered: Schema.Literal(0),
      input_tokens: Schema.Null,
    }),
  ]),
);

const decodeHit = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ id: Schema.String, value: Schema.Literal("骑自行车") })]),
);
const decodeSources = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ quote: Schema.String, request: Schema.String })]),
);

export const demo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped();
  const first = { request_id: SecureRandom.uuidV4Unsafe(), text: "我喜欢骑自行车。" };
  const { url, turn, prefix } = yield* Effect.scoped(
    Effect.gen(function* () {
      const call = yield* server(dir);
      const [persona] = yield* decodePersonas(yield* call("personas"));
      const session = yield* decodeSession(
        yield* call("conversations", { persona_id: persona.id }),
      );
      const url = "conversations/" + session.id;
      const turn = yield* call(url + "/messages", first);
      yield* Console.log((yield* reply(turn)).assistant_text);
      return { url, turn, prefix: "personas/" + persona.id + "/" };
    }),
  );
  const call = yield* server(dir);
  const history = yield* decodeHistory(yield* call(url));
  const replay = yield* call(url + "/messages", first);
  if (!Equal.equals(history.turns, [turn]) || !Equal.equals(replay, turn))
    return yield* Effect.fail("history or replay mismatch");
  yield* Console.log("重启后恢复首轮，同一请求重放未增加轮次。");
  yield* call(prefix + "dream", {});
  const [hit] = yield* decodeHit(yield* call(prefix + "search", { q: "单车" }));
  const [source] = yield* decodeSources(yield* call(prefix + "memories/" + hit.id + "/sources"));
  if (source.request !== first.request_id || source.quote !== first.text)
    return yield* Effect.fail("source mismatch");
  yield* Console.log("检索「单车」命中「" + hit.value + "」，原话与请求号一致。");
  const second = yield* call(url + "/messages", {
    request_id: SecureRandom.uuidV4Unsafe(),
    text: "我计划周末骑车。",
  });
  yield* Console.log((yield* reply(second)).assistant_text);
  const report = yield* call("usage");
  yield* usage(report);
  yield* Console.log("Usage", report);
}).pipe(Effect.scoped);

if (import.meta.main) {
  Command.run(
    Command.make("demo", {}, () => demo),
    { version: manifest.version },
  ).pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
    NodeRuntime.runMain,
  );
}
