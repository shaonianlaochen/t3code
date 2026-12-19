import type { Limits, Purpose } from "./limits.ts";
import { format, instructions } from "./memory/semantic.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Redacted from "effect/Redacted";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { Persona, Settings } from "./config.ts";

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const optionalCount = Schema.optionalKey(Schema.NullOr(count));
export const Usage = Schema.Struct({
  input_tokens: count,
  output_tokens: count,
  input_tokens_details: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        cached_tokens: optionalCount,
        cache_write_tokens: optionalCount,
      }),
    ),
  ),
  output_tokens_details: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        reasoning_tokens: optionalCount,
      }),
    ),
  ),
});
const optionalText = Schema.optionalKey(Schema.NullOr(Schema.String));
const decode = Schema.decodeUnknownEffect(
  Schema.Struct({
    id: Schema.String,
    model: Schema.String,
    status: Schema.String,
    output: Schema.Array(
      Schema.Struct({
        type: Schema.String,
        role: optionalText,
        content: Schema.optionalKey(
          Schema.NullOr(
            Schema.Array(
              Schema.Struct({
                type: Schema.String,
                text: optionalText,
                refusal: optionalText,
              }),
            ),
          ),
        ),
      }),
    ),
    usage: Schema.optionalKey(Schema.NullOr(Usage)),
  }),
);

export interface Result {
  readonly text?: string;
  readonly error?: string;
  readonly responseId?: string;
  readonly model?: string;
  readonly usage?: typeof Usage.Type | null | undefined;
}

export interface Message {
  readonly role: "user" | "assistant" | "developer";
  readonly content: string;
}

export const makeResponder = Effect.fn("Responses.make")(function* (
  chat: Settings["chat"],
  limits: Limits,
  key?: Redacted.Redacted<string>,
) {
  const client = yield* HttpClient.HttpClient;
  if (chat.provider === "mock") {
    return {
      analyze: undefined,
      respond: (persona: Persona, input: readonly Message[]): Effect.Effect<Result> =>
        Effect.succeed({
          text: `[模拟 · ${persona.name}] ${input.at(-1)?.content}`,
          model: "echo",
        }),
    };
  }
  if (!key || !/^[!-~]+$/.test(Redacted.value(key)))
    return yield* Effect.fail("HARNESS_OPENAI_API_KEY required");
  const endpoint = HttpClientRequest.post("https://api.openai.com/v1/responses").pipe(
    HttpClientRequest.bearerToken(key),
  );
  const complete = Effect.fn("Responses.complete")(function* (body: unknown) {
    const request = yield* HttpClientRequest.bodyJson(endpoint, body);
    const response = yield* client.execute(request);
    if (response.status < 200 || response.status >= 300) {
      return { error: `upstream_http_${response.status}` };
    }
    const data = yield* response.json.pipe(
      Effect.flatMap(decode),
      Effect.mapError(() => "invalid_response" as const),
    );
    const text = data.output
      .flatMap((item) =>
        item.type === "message" && item.role === "assistant" ? (item.content ?? []) : [],
      )
      .map((part) =>
        part.type === "output_text" ? part.text : part.type === "refusal" ? part.refusal : null,
      )
      .filter(Boolean)
      .join("\n")
      .trim();
    const meta = { responseId: data.id, model: data.model, usage: data.usage };
    if (data.status !== "completed") return { ...meta, error: "upstream_incomplete" };
    return text ? { ...meta, text } : { ...meta, error: "missing_text" };
  });
  const call = (purpose: Purpose, seq: number, system: string, input: readonly Message[]) => {
    const body = {
      model: chat.model,
      reasoning: { effort: chat.effort },
      instructions: system,
      input,
      max_output_tokens: chat.max_output_tokens ?? 1024,
      store: false,
      ...(purpose === "analysis" ? { text: { format } } : {}),
    };
    const bytes = new TextEncoder().encode(JSON.stringify(body)).length;
    return limits.call(
      purpose,
      seq,
      bytes,
      complete(body).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.timeout("60 seconds"),
        Effect.catch((cause) =>
          Effect.succeed({
            error: cause === "invalid_response" ? cause : "upstream_transport_unknown",
          }),
        ),
      ),
    );
  };
  return {
    respond: (persona: Persona, input: readonly Message[], seq: number) =>
      call("chat", seq, `你的名字是${persona.name}。\n${persona.instructions}`, input),
    analyze: (seq: number, user: string, assistant: string) =>
      call("analysis", seq, instructions, [
        { role: "user", content: JSON.stringify({ user, assistant }) },
      ]),
  };
});
