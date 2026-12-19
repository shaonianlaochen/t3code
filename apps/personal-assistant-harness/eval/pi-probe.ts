import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { makeChat } from "../src/chat.ts";
import { openDatabase } from "../src/database.ts";
import { makeMemoryStore } from "../src/memory/store.ts";
import { localPi, localTarget, type PiStream } from "./pi-local.ts";

const persona = {
  id: "sample",
  name: "演示",
  instructions: "用中文简短自然地回答，最多两句话。不确定时说不知道。",
};
const statement = "我喜欢折纸。";
const question = "你记得我的喜好吗？";

// This entry point accepts neither user prompts nor a pre-existing data directory.
export function probe(host: string, stream: PiStream, transport: typeof fetch) {
  const calls: {
    purpose: string;
    deltas: number;
    error?: string;
    model?: string;
    input?: number;
    output?: number;
    cached?: number | null;
    write?: number | null;
  }[] = [];
  let streamed = "";
  let stage = "init";
  const pi = localPi(
    host,
    stream,
    (piece) => {
      streamed += piece;
    },
    ({ purpose, deltas, result }) => {
      const u = result.usage;
      calls.push({
        purpose,
        deltas,
        ...(u && result.model
          ? {
              model: result.model,
              input: u.input_tokens,
              output: u.output_tokens,
              cached: u.input_tokens_details?.cached_tokens ?? null,
              write: u.input_tokens_details?.cache_write_tokens ?? null,
            }
          : { error: result.error ?? "unknown" }),
      });
    },
    transport,
  );
  const open = Effect.fn("Probe.open")(function* (dir: string, analyze: boolean) {
    const sql = yield* openDatabase(dir);
    const settings = {
      chat: localTarget,
      personas: [persona] as const,
      memory: { share_with_model: true, analyze_with_model: analyze },
    };
    const { memory } = yield* makeMemoryStore(sql, dir, analyze ? pi.analyze : undefined, settings);
    return { memory, chat: yield* makeChat(sql, settings, pi.respond, memory) };
  });
  const run = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const first = yield* Effect.scoped(
      Effect.gen(function* () {
        const { memory, chat } = yield* open(dir, true);
        const { id } = yield* chat.create(persona.id);
        stage = "conversation";
        const turn = yield* chat.send(id, "one", statement);
        if (!turn.assistant_text || turn.assistant_text !== streamed || (calls[0]?.deltas ?? 0) < 2)
          return yield* Effect.fail(stage);
        const replay = yield* chat.send(id, "one", statement);
        stage = "replay";
        if (replay.seq !== turn.seq || calls.length !== 1) return yield* Effect.fail("replay");
        stage = "analysis";
        yield* memory.drain;
        const claims = yield* memory.list(persona.id);
        const fact = claims[0];
        const [denial] = yield* memory.denials(persona.id);
        if (denial) {
          stage =
            denial.reason === "invalid_analysis"
              ? "invalid_analysis"
              : denial.reason === "protected_field"
                ? "protected_field"
                : "analysis_rejected";
          return yield* Effect.fail(stage);
        }
        if (!fact) {
          stage = "no_claim";
          return yield* Effect.fail(stage);
        }
        stage = "fact";
        if (claims.length !== 1 || fact.state !== "active" || fact.value !== "折纸")
          return yield* Effect.fail(stage);
        stage = "source";
        const [source] = yield* memory.sources(persona.id, fact.id);
        if (source?.conversation !== id || source.subject !== "user")
          return yield* Effect.fail("source");
        return { id, claim: fact.id };
      }),
    );
    stage = "reopen";
    const { memory, chat } = yield* open(dir, false);
    const { id } = yield* chat.create(persona.id);
    if (first.id === id || (yield* memory.search(persona.id, question))[0]?.id !== first.claim)
      return yield* Effect.fail(stage);
    stage = "recall";
    streamed = "";
    const reply = yield* chat.send(id, "two", question);
    if (!reply.assistant_text || reply.assistant_text !== streamed || !streamed.includes("折纸"))
      return yield* Effect.fail(stage);
    stage = "usage";
    const [usage] = yield* chat.usage;
    const conversations = calls.filter((c) => c.purpose === "chat");
    if (
      calls.length !== 3 ||
      usage?.metered !== 2 ||
      usage.requested_model !== localTarget.model ||
      usage.input_tokens !== conversations.reduce((n, c) => n + (c.input ?? 0), 0) ||
      usage.output_tokens !== conversations.reduce((n, c) => n + (c.output ?? 0), 0)
    )
      return yield* Effect.fail(stage);
    return "complete";
  });
  return run.pipe(
    Effect.scoped,
    Effect.match({
      onFailure: () => ({ stage, calls }),
      onSuccess: () => ({ stage: "complete", calls }),
    }),
    Effect.provide(Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto)),
    Effect.runPromise,
  );
}
