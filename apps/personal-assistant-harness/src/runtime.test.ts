// @effect-diagnostics nodeBuiltinImport:off -- Test the on-disk SQLite format with a separate native connection.
import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { FetchHttpClient, HttpRouter } from "effect/http";
import { expect, it as effectIt } from "@effect/vitest";
import * as Fiber from "effect/Fiber";
import { settingsFromToml } from "./config.ts";
import { runtime } from "./runtime.ts";

const personas = `
[[personas]]
id="one"
name="甲"
instructions="只说短句"
[[personas]]
id="two"
name="乙"
instructions="另一个人格"
`;
const official = `[chat]
provider="openai"
model="gpt-6.2-sol"
effort="medium"
history_turns=1
${personas}`;
const mock = `[chat]
provider="mock"
model="echo"
${personas}`;
const token = "local-fixture-only-" + "x".repeat(32);
const completion = {
  id: "resp_fixture",
  model: "gpt-6.2-sol-snapshot",
  status: "completed",
  output: [
    { type: "reasoning", summary: [] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "回复" }] },
  ],
  usage: {
    input_tokens: 100,
    output_tokens: 20,
    input_tokens_details: { cached_tokens: 60, cache_write_tokens: 10 },
    output_tokens_details: { reasoning_tokens: 8 },
  },
};
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped();
});

const start = Effect.fn("Test.start")(function* (
  dir: string,
  options: {
    config?: string;
    fetch?: typeof fetch;
    key?: string | null;
    token?: string;
  } = {},
) {
  const scope = yield* Scope.fork(yield* Effect.scope);
  const close = Scope.close(scope, Exit.void);
  const transport =
    options.fetch ??
    (async () => {
      throw new Error("unexpected fetch");
    });
  const key = options.key === null ? undefined : Redacted.make(options.key ?? "fixture-only");
  const api = yield* settingsFromToml(options.config ?? official).pipe(
    Effect.flatMap((settings) =>
      runtime(settings, dir, Redacted.make(options.token ?? token), key),
    ),
    Scope.provide(scope),
    Effect.provide(
      Layer.mergeAll(
        SecureRandom.layerWebCrypto,
        FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, transport))),
      ),
    ),
  );
  const web = HttpRouter.toWebHandler(api, { disableLogger: true });
  yield* Scope.addFinalizer(
    scope,
    Effect.promise(() => web.dispose()),
  );
  const call = (
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
    signal?: AbortSignal,
  ) =>
    Effect.promise(async () => {
      const response = await web.handler(
        new Request("http://127.0.0.1/v1/" + path, {
          method: body ? "POST" : "GET",
          headers: {
            host: "127.0.0.1",
            authorization: "Bearer " + token,
            "content-type": "application/json",
            ...headers,
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          ...(signal ? { signal } : {}),
        }),
      );
      const data: unknown = response.headers.get("content-type")?.includes("application/json")
        ? await response.json()
        : await response.text();
      return { status: response.status, data };
    });
  const create = Effect.fn("Test.create")(function* (persona_id = "one") {
    const r = yield* call("conversations", { persona_id });
    expect(r.status).toBe(201);
    return "conversations/" + (r.data as { id: string }).id;
  });
  const send = (
    url: string,
    text = "你好",
    request_id = SecureRandom.uuidV4Unsafe(),
    signal?: AbortSignal,
  ) => call(url + "/messages", { text, request_id }, {}, signal);
  return {
    call,
    create,
    send,
    close,
  };
});

effectIt.layer(NodeServices.layer)("M1 runtime", (it) => {
  it.effect("requires dedicated credentials and only uses mock when configured", () =>
    Effect.gen(function* () {
      const dir = yield* fixture;
      expect(String(yield* Effect.flip(start(dir, { key: null })))).toContain(
        "HARNESS_OPENAI_API_KEY",
      );
      expect(String(yield* Effect.flip(start(dir, { token: "short" })))).toContain(
        "HARNESS_LOCAL_TOKEN",
      );
      const c = yield* start(dir, { key: null, config: mock });
      expect((yield* c.call("personas")).data).toEqual([
        { id: "one", name: "甲" },
        { id: "two", name: "乙" },
      ]);
      expect(yield* c.send(yield* c.create())).toMatchObject({
        status: 200,
        data: { assistant_text: "[模拟 · 甲] 你好" },
      });
      expect((yield* c.call("usage")).data).toMatchObject([
        { provider: "mock", metered: 0, input_tokens: null },
      ]);
    }),
  );

  it.effect(
    "rejects duplicate personas, implicit reasoning, inline keys and unknown providers",
    () =>
      Effect.gen(function* () {
        for (const text of [
          mock.replace('"two"', '"one"'),
          official.replace('effort="medium"', ""),
          mock.replace("[chat]", '[chat]\napi_key="bad"'),
          mock.replace('"mock"', '"other"'),
        ]) {
          expect(yield* Effect.exit(settingsFromToml(text))).toMatchObject({ _tag: "Failure" });
        }
      }),
  );

  it.effect("authenticates, restricts host and rejects bad IDs and empty messages", () =>
    Effect.gen(function* () {
      const dir = yield* fixture;
      const c = yield* start(dir);
      expect((yield* c.call("usage", undefined, { authorization: "wrong" })).status).toBe(401);
      expect((yield* c.call("usage", undefined, { host: "example.org" })).status).toBe(400);
      expect((yield* c.call("conversations", { persona_id: "absent" })).status).toBe(404);
      expect((yield* c.call("conversations/" + SecureRandom.uuidV4Unsafe())).status).toBe(404);
      const url = yield* c.create();
      expect((yield* c.send(url, "   ")).status).toBe(422);
      expect((yield* c.send(url, "hi", "invalid")).status).toBe(422);
      expect(
        (yield* c.call(url + "/messages", {
          text: "hi",
          request_id: SecureRandom.uuidV4Unsafe(),
          model: "other",
        })).status,
      ).toBe(422);
      expect((yield* c.call("usage")).data).toEqual([]);
    }),
  );

  it.effect(
    "keeps persona snapshots, bounded history, model pinning and reported usage across restarts",
    () =>
      Effect.gen(function* () {
        const dir = yield* fixture;
        const requests: Request[] = [];
        const fetcher: typeof fetch = async (url, init) => {
          requests.push(new Request(url, init));
          return Response.json(completion);
        };
        let url: string;
        {
          const c = yield* start(dir, { fetch: fetcher });
          url = yield* c.create();
          expect((yield* c.send(url, "第一条")).status).toBe(200);
          expect((yield* c.send(yield* c.create("two"), "私有")).status).toBe(200);
          expect(yield* Effect.promise(() => requests[1]!.json())).toMatchObject({
            instructions: "你的名字是乙。\n另一个人格",
            input: [{ role: "user", content: "私有" }],
          });
          yield* c.close;
        }
        {
          const c = yield* start(dir, {
            fetch: fetcher,
            config: official.replace("只说短句", "已改"),
          });
          yield* c.send(url, "第二条");
          yield* c.send(url, "第三条");
          const last = requests.at(-1);
          expect(last?.url).toBe("https://api.openai.com/v1/responses");
          expect(last?.method).toBe("POST");
          expect(last?.headers.get("authorization")).toBe("Bearer fixture-only");
          expect(last?.redirect).toBe("manual");
          expect(yield* Effect.promise(() => last!.json())).toEqual({
            model: "gpt-6.2-sol",
            reasoning: { effort: "medium" },
            store: false,
            max_output_tokens: 1024,
            instructions: "你的名字是甲。\n只说短句",
            input: [
              { role: "user", content: "第二条" },
              { role: "assistant", content: "回复" },
              { role: "user", content: "第三条" },
            ],
          });
          expect((yield* c.call(url)).data).toMatchObject({
            turns: [{ user_text: "第一条" }, { user_text: "第二条" }, { user_text: "第三条" }],
          });
          expect((yield* c.call("usage")).data).toMatchObject([
            {
              actual_model: completion.model,
              completed: 4,
              metered: 4,
              input_tokens: 400,
              output_tokens: 80,
              cached_tokens: 240,
              cache_write_tokens: 40,
              reasoning_tokens: 32,
            },
          ]);
          yield* c.close;
        }
        for (const config of [
          official.replace("gpt-6.2-sol", "other"),
          official.replace("medium", "low"),
          mock,
        ]) {
          const changed = yield* start(dir, { config });
          expect(yield* changed.send(url)).toMatchObject({
            status: 409,
            data: { detail: "target_changed" },
          });
          yield* changed.close;
        }
        const fs = yield* (yield* FileSystem.FileSystem).readFile(dir + "/sessions.sqlite3");
        expect(new TextDecoder().decode(fs)).not.toContain("fixture-only");
      }),
  );

  it.effect("normalizes legacy UUIDs and measures trimmed text in Unicode code points", () =>
    Effect.gen(function* () {
      const c = yield* start(yield* fixture, { config: mock });
      const url = yield* c.create();
      const key = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
      const text = "🌿".repeat(16000);
      expect((yield* c.send(url, text + "好")).status).toBe(422);
      const turn = yield* c.send(url, "  " + text + " ", key.replaceAll("-", "").toUpperCase());
      expect(turn).toMatchObject({ status: 200, data: { request_id: key, user_text: text } });
      expect(yield* c.send(url.replaceAll("-", ""), text, key)).toEqual(turn);
      expect((yield* c.call("usage")).data).toMatchObject([{ turns: 1 }]);
    }),
  );

  it.effect("rejects a future database before applying M1 recovery", () =>
    Effect.gen(function* () {
      const dir = yield* fixture;
      const db = new NodeSqlite.DatabaseSync(dir + "/sessions.sqlite3");
      try {
        db.exec("PRAGMA user_version=2");
      } finally {
        db.close();
      }
      expect(yield* Effect.flip(start(dir))).toBe("unsupported_database_version");
      const check = new NodeSqlite.DatabaseSync(dir + "/sessions.sqlite3", { readOnly: true });
      try {
        expect(check.prepare("PRAGMA user_version").get()?.user_version).toBe(2);
        expect(check.prepare("SELECT name FROM sqlite_master").all()).toEqual([]);
      } finally {
        check.close();
      }
    }),
  );

  it.effect("deduplicates concurrent sends without blocking a different conversation", () =>
    Effect.gen(function* () {
      const dir = yield* fixture;
      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      let calls = 0;
      const c = yield* start(dir, {
        fetch: async () => {
          if (++calls === 1) {
            started.resolve();
            await finish.promise;
          }
          return Response.json(completion);
        },
      });
      const url = yield* c.create(),
        other = yield* c.create(),
        key = SecureRandom.uuidV4Unsafe();
      const first = yield* Effect.forkChild(c.send(url, "你好", key));
      yield* Effect.promise(() => started.promise);
      try {
        expect((yield* c.send(url, "你好", key)).status).toBe(202);
        expect((yield* c.send(url)).status).toBe(409);
        expect((yield* c.send(other)).status).toBe(200);
      } finally {
        finish.resolve();
      }
      const original = yield* Fiber.join(first);
      expect(yield* c.send(url, "你好", key)).toEqual(original);
      expect((yield* c.send(url, "改写", key)).status).toBe(409);
      expect(calls).toBe(2);
    }),
  );

  it.effect.each([401, 429, 503, 302])("sanitizes HTTP %i without retry or fallback", (status) =>
    Effect.gen(function* () {
      const dir = yield* fixture;
      let calls = 0;
      const c = yield* start(dir, {
        fetch: async () => {
          calls++;
          return new Response("sensitive diagnostic", {
            status,
            headers: { Location: "https://example.org" },
          });
        },
      });
      const url = yield* c.create(),
        key = SecureRandom.uuidV4Unsafe();
      for (let i = 0; i < 2; i++) {
        const result = yield* c.send(url, "你好", key);
        expect(result).toMatchObject({ status: 502, data: { error: "upstream_http_" + status } });
        expect(JSON.stringify(result)).not.toContain("sensitive");
      }
      expect(calls).toBe(1);
      expect((yield* c.call("usage")).data).toMatchObject([{ failed: 1, metered: 0 }]);
    }),
  );

  it.effect("counts reported usage on incomplete turns but excludes them from history", () =>
    Effect.gen(function* () {
      const dir = yield* fixture;
      const inputs: unknown[] = [];
      const c = yield* start(dir, {
        fetch: async (url, init) => {
          inputs.push(await new Request(url, init).json());
          return Response.json(
            inputs.length === 1 ? { ...completion, status: "incomplete" } : completion,
          );
        },
      });
      const url = yield* c.create();
      expect(yield* c.send(url, "failed")).toMatchObject({
        status: 502,
        data: { assistant_text: null },
      });
      expect((yield* c.send(url)).status).toBe(200);
      expect(inputs[1]).toMatchObject({ input: [{ role: "user", content: "你好" }] });
      expect((yield* c.call("usage")).data).toMatchObject([
        { failed: 1, metered: 2, input_tokens: 200 },
      ]);
    }),
  );

  it.effect("refuses a second owner and marks a lost pending turn interrupted without retry", () =>
    Effect.gen(function* () {
      const dir = yield* fixture;
      let url: string;
      {
        const c = yield* start(dir, { config: mock });
        url = yield* c.create();
        expect(String(yield* Effect.flip(start(dir)))).toContain("directory_busy");
        yield* c.close;
      }
      const db = new NodeSqlite.DatabaseSync(dir + "/sessions.sqlite3");
      const key = SecureRandom.uuidV4Unsafe();
      try {
        expect(db.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
        db.prepare(
          "INSERT INTO turns(conversation_id,request_id,user_text,state) SELECT id,?,'你好','pending' FROM conversations",
        ).run(key);
        expect(db.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
      } finally {
        db.close();
      }
      const c = yield* start(dir, { config: mock });
      expect(yield* c.send(url, "你好", key)).toMatchObject({
        status: 409,
        data: { state: "interrupted", error: "outcome_unknown" },
      });
      expect((yield* c.call("usage")).data).toMatchObject([{ interrupted: 1, metered: 0 }]);
    }),
  );

  it.effect.each(["timeout", "malformed", "empty", "no_usage"])("handles %s responses", (mode) =>
    Effect.gen(function* () {
      const dir = yield* fixture;
      const c = yield* start(dir, {
        fetch: async () => {
          if (mode === "timeout") throw new Error("sensitive diagnostic");
          if (mode === "malformed") return new Response("sensitive diagnostic");
          return Response.json(
            mode === "empty" ? { ...completion, output: [] } : { ...completion, usage: undefined },
          );
        },
      });
      const result = yield* c.send(yield* c.create());
      expect(JSON.stringify(result)).not.toContain("sensitive");
      expect(result.status).toBe(mode === "no_usage" ? 200 : 502);
      expect((yield* c.call("usage")).data).toMatchObject([
        mode === "empty" ? { input_tokens: 100 } : { metered: 0, output_tokens: null },
      ]);
    }),
  );

  it.effect("releases a cancelled turn and never reissues an uncertain call", () =>
    Effect.gen(function* () {
      const dir = yield* fixture;
      const started = Promise.withResolvers<void>();
      let calls = 0;
      const c = yield* start(dir, {
        fetch: async (_url, init) => {
          if (++calls > 1) return Response.json(completion);
          started.resolve();
          return new Promise((_resolve, reject) =>
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            }),
          );
        },
      });
      const url = yield* c.create(),
        key = SecureRandom.uuidV4Unsafe();
      const abortScope = yield* Scope.fork(yield* Effect.scope);
      const signal = yield* Scope.provide(Effect.abortSignal, abortScope);
      const first = yield* Effect.forkChild(c.send(url, "你好", key, signal));
      yield* Effect.promise(() => started.promise);
      yield* Scope.close(abortScope, Exit.void);
      yield* Fiber.join(first);
      expect(yield* c.send(url, "你好", key)).toMatchObject({ data: { error: "outcome_unknown" } });
      expect((yield* c.send(url)).status).toBe(200);
      expect(calls).toBe(2);
    }),
  );
});
