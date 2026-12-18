import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Persona } from "../src/config.ts";
import { format, instructions } from "../src/memory/semantic.ts";
import type { Message, Result } from "../src/responses.ts";

const provider = "qwen4-local";
const model = "qwen4-35b-a3b-ud-iq4-xs";
export const localTarget = Object.freeze({
  provider: "pi",
  model: `${provider}/${model}`,
  effort: "off",
} as const);
const maxTokens = 384;

// The shared wire schema lists fact and Reflection fields in a single enum.
const analysisInstructions = `${instructions}
按陈述主体选择字段。subject=user 的事实断言、更正或撤回使用对应的用户事实字段，个人兴趣爱好和偏好归入 field=喜好，assistant_span 留空。
仅当 act=feedback 且 subject=interaction 时才可使用 field=兴趣 或 field=表达方式，并须在 assistant_span 引用获得用户肯定的助手原文。`;
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const wireUsage = Schema.Struct({
  prompt_tokens: count,
  completion_tokens: count,
  total_tokens: count,
  prompt_tokens_details: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        cached_tokens: Schema.optionalKey(count),
        cache_write_tokens: Schema.optionalKey(count),
      }),
    ),
  ),
  completion_tokens_details: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        reasoning_tokens: Schema.optionalKey(count),
      }),
    ),
  ),
});
const readChunk = Schema.decodeUnknownSync(
  Schema.Struct({
    model: Schema.String,
    choices: Schema.Array(
      Schema.Struct({
        finish_reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
        delta: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
      }),
    ),
    usage: Schema.optionalKey(Schema.NullOr(wireUsage)),
  }),
);
const readCatalog = Schema.decodeUnknownSync(
  Schema.Struct({
    data: Schema.Array(Schema.Struct({ id: Schema.String })),
  }),
);
const readEvent = Schema.decodeUnknownSync(
  Schema.Struct({
    type: Schema.String,
    delta: Schema.optionalKey(Schema.Unknown),
    reason: Schema.optionalKey(Schema.String),
    message: Schema.optionalKey(
      Schema.Struct({
        model: Schema.String,
        provider: Schema.String,
        usage: Schema.Struct({ input: count, output: count, cacheRead: count, cacheWrite: count }),
      }),
    ),
  }),
);

// Supplied by the installed Pi SDK. No coding-agent session, CLI profile, tools or plugins.
export type PiStream = (
  model: object,
  context: object,
  options: {
    signal: AbortSignal;
    maxRetries: number;
    maxTokens: number;
    apiKey: string;
    cacheRetention: "none";
    onProviderStreamEvent: (chunk: unknown) => void;
    fetch: typeof fetch;
  },
) => AsyncIterable<unknown>;

type Purpose = "chat" | "analysis";
type Observation = { purpose: Purpose; deltas: number; result: Result };

export function localPi(
  host: string,
  stream: PiStream,
  onText: (piece: string) => void,
  observe: (value: Observation) => void,
  transport: typeof fetch,
) {
  if (
    !/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host) ||
    new URL(`http://${host}`).hostname !== host
  )
    throw Error("invalid_local_address");
  const baseUrl = `http://${host}:18097/v1`;
  const sequence: Purpose[] = ["chat", "analysis", "chat"];
  let blocked = false;
  let busy = false;
  const invoke = (purpose: Purpose, system: string, messages: readonly Message[]) =>
    Effect.promise(async (cancel): Promise<Result> => {
      if (blocked || busy || sequence[0] !== purpose) return { error: "local_paused" };
      busy = true;
      sequence.shift();
      let deltas = 0;
      let sent = false;
      let stopped = false;
      let usage: typeof wireUsage.Type | undefined;
      let text = "";
      let error = "catalog_unavailable";
      const controller = new AbortController();
      const signal = AbortSignal.any([cancel, controller.signal, AbortSignal.timeout(90_000)]);
      try {
        const catalog = await transport(baseUrl + "/models", { redirect: "error", signal });
        if (!catalog.ok) {
          await catalog.body?.cancel();
          throw Error();
        }
        const { data } = readCatalog(await catalog.json());
        error = "model_mismatch";
        if (data.length !== 1 || data[0]?.id !== model) throw Error();
        const descriptor = {
          id: model,
          name: model,
          api: "openai-completions",
          provider,
          baseUrl,
          input: ["text"],
          reasoning: false,
          contextWindow: 8192,
          maxTokens,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        };
        const body = encode({
          model,
          messages: [{ role: "system", content: system }, ...messages],
          stream: true,
          stream_options: { include_usage: true },
          max_tokens: maxTokens,
          chat_template_kwargs: { enable_thinking: false },
          ...(purpose === "analysis"
            ? {
                response_format: {
                  type: format.type,
                  json_schema: {
                    name: format.name,
                    strict: format.strict,
                    schema: format.schema,
                  },
                },
              }
            : {}),
        });
        error = "input_limit";
        if (new TextEncoder().encode(body).length > 7200) throw Error();
        error = "local_transport";
        const events = stream(
          descriptor,
          { messages: [] },
          {
            apiKey: "local-only",
            signal,
            maxRetries: 0,
            maxTokens,
            cacheRetention: "none",
            // Do not forward SDK auth, ambient headers, tool selections or provider defaults.
            fetch: async (url, init) => {
              if (
                sent ||
                String(url) !== baseUrl + "/chat/completions" ||
                init?.method !== "POST"
              ) {
                error = "unexpected_request";
                throw Error();
              }
              sent = true;
              const response = await transport(baseUrl + "/chat/completions", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body,
                redirect: "error",
                signal,
              });
              if (!response.ok) {
                error = "local_http_" + response.status;
                await response.body?.cancel();
                throw Error();
              }
              return response;
            },
            onProviderStreamEvent(raw) {
              error = "invalid_chunk";
              const chunk = readChunk(raw);
              error = "model_mismatch";
              if (chunk.model !== model) throw Error();
              error = "unexpected_output";
              if (chunk.choices.length > 1) throw Error();
              const choice = chunk.choices[0];
              if (stopped && choice) throw Error();
              if (
                choice?.delta &&
                Object.entries(choice.delta).some(
                  ([k, v]) => !["role", "content"].includes(k) && v != null && v !== "",
                )
              )
                throw Error();
              if (choice?.finish_reason) {
                if (choice.finish_reason !== "stop" || stopped) throw Error();
                stopped = true;
              }
              if (chunk.usage) {
                if (usage || !stopped) throw Error();
                usage = chunk.usage;
              }
              error = "incomplete_stream";
            },
          },
        );
        for await (const raw of events) {
          const event = readEvent(raw);
          if (event.type === "text_delta" && typeof event.delta === "string") {
            if (!event.delta) continue;
            if (!sent || signal.aborted || text.length + event.delta.length > 16384) throw Error();
            text += event.delta;
            deltas++;
            if (purpose === "chat") onText(event.delta);
          } else if (event.type === "done") {
            const msg = event.message;
            if (
              !sent ||
              !stopped ||
              !text.trim() ||
              event.reason !== "stop" ||
              signal.aborted ||
              msg?.model !== model ||
              msg.provider !== provider
            )
              throw Error();
            error = "unverified_usage";
            const u = usage;
            const pi = msg.usage;
            if (
              !u ||
              pi.cacheRead !== (u.prompt_tokens_details?.cached_tokens ?? 0) ||
              pi.cacheWrite !== (u.prompt_tokens_details?.cache_write_tokens ?? 0) ||
              !u.prompt_tokens ||
              !u.completion_tokens ||
              u.total_tokens !== u.prompt_tokens + u.completion_tokens ||
              u.completion_tokens > maxTokens ||
              u.completion_tokens_details?.reasoning_tokens ||
              pi.input + pi.cacheRead + pi.cacheWrite !== u.prompt_tokens ||
              pi.output !== u.completion_tokens
            )
              throw Error();
            const result: Result = {
              text,
              model,
              usage: {
                input_tokens: u.prompt_tokens,
                output_tokens: u.completion_tokens,
                input_tokens_details: u.prompt_tokens_details ?? null,
                output_tokens_details: u.completion_tokens_details ?? null,
              },
            };
            observe({ purpose, deltas, result });
            return result;
          } else if (!["start", "text_start", "text_end"].includes(event.type)) throw Error();
        }
        throw Error();
      } catch {
        blocked = true;
        const result = { error: signal.aborted ? "local_interrupted" : error };
        observe({ purpose, deltas, result });
        return result;
      } finally {
        controller.abort();
        busy = false;
      }
    });
  return {
    respond: (persona: Persona, input: readonly Message[]) =>
      invoke("chat", persona.instructions, input),
    analyze: (_seq: number, user: string, assistant: string) =>
      invoke("analysis", analysisInstructions, [
        { role: "user", content: encode({ user, assistant }) },
      ]),
  };
}
