import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { inspectCodex, type Discovery } from "../eval/codex-offline.ts";
import { localPi, type PiStream } from "../eval/pi-local.ts";
import { format } from "./memory/semantic.ts";
import { probe } from "../eval/pi-probe.ts";

const host = "172.18.0.2";
const model = "qwen4-35b-a3b-ud-iq4-xs";
const persona = { id: "sample", name: "测试", instructions: "简短" };
const observation = {
  act: "assert",
  subject: "user",
  field: "喜好",
  value: "折纸",
  quote: "我喜欢折纸。",
  previous: "",
  assistant_span: "",
};
const usage = {
  prompt_tokens: 31,
  completion_tokens: 7,
  total_tokens: 38,
  prompt_tokens_details: { cached_tokens: 4 },
};

function fixture(mode = "valid", analysis = observation) {
  const requests: RequestInit[] = [];
  const transport: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/models"))
      return Response.json({ data: [{ id: mode === "catalog" ? "default" : model }] });
    requests.push(init!);
    return new Response(null, { status: mode === "quota" ? 429 : 200 });
  };
  const stream: PiStream = async function* (descriptor, _context, options) {
    expect(options.maxRetries).toBe(0);
    expect(descriptor).toMatchObject({ id: model, provider: "qwen4-local", reasoning: false });
    const url = "http://" + host + ":18097/v1/chat/completions";
    await options.fetch(url, { method: "POST" });
    if (mode === "repeat") await options.fetch(url, { method: "POST" });
    options.onProviderStreamEvent({
      model: mode === "redirect" ? "different" : model,
      choices: [
        {
          delta:
            mode === "tools"
              ? { tool_calls: [{}] }
              : mode === "effort"
                ? { reasoning_content: "x" }
                : {},
        },
      ],
    });
    const text =
      requests.length === 2
        ? JSON.stringify(
            mode === "invalid"
              ? {}
              : mode === "ignore"
                ? { ...observation, act: "ignore" }
                : analysis,
          )
        : "记得你喜欢折纸。";
    yield { type: "text_delta", delta: text.slice(0, 2) };
    yield { type: "text_delta", delta: text.slice(2) };
    if (mode === "disconnect") return;
    options.onProviderStreamEvent({
      model,
      choices: [{ finish_reason: mode === "length" ? "length" : "stop" }],
      usage:
        mode === "unmetered" ? null : mode === "total" ? { ...usage, total_tokens: 99 } : usage,
    });
    yield {
      type: "done",
      reason: "stop",
      message: {
        model,
        provider: "qwen4-local",
        usage: { input: 27, output: 7, cacheRead: mode === "cache" ? 0 : 4, cacheWrite: 0 },
      },
    };
  };
  return { requests, transport, stream };
}
it("passes only text to the pinned local endpoint, grounds a fact and reads it after reopening SQLite", async () => {
  const { stream, transport, requests } = fixture();
  const result = await probe(host, stream, transport);
  expect(result.stage).toBe("complete");
  expect(result.calls.map((c) => c.purpose)).toEqual(["chat", "analysis", "chat"]);
  expect(requests).toHaveLength(3);
  for (const [index, request] of requests.entries()) {
    expect(request.headers).toEqual({ "content-type": "application/json" });
    expect(request.redirect).toBe("error");
    const body = JSON.parse(String(request.body));
    expect(body).toEqual({
      model,
      messages: expect.any(Array),
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 384,
      chat_template_kwargs: { enable_thinking: false },
      ...(index === 1
        ? {
            response_format: {
              type: "json_schema",
              json_schema: expect.objectContaining({ strict: true }),
            },
          }
        : {}),
    });
    if (index === 2) {
      expect(body.messages).toHaveLength(3);
      expect(body.messages[1].content).toContain("折纸");
      expect(body.messages[2].content).not.toContain("折纸");
    }
  }
});
it("describes user preferences and reflection separately without changing the wire schema", async () => {
  const f = fixture();
  await probe(host, f.stream, f.transport);
  const { messages, response_format } = JSON.parse(String(f.requests[1]?.body));
  expect(response_format.json_schema.schema).toEqual(format.schema);
  expect(messages[0].content).toMatch(/subject=user[^。\n]*field=喜好/u);
  expect(messages[0].content).toMatch(/act=feedback[^。\n]*field=兴趣[^。\n]*field=表达方式/u);
  expect(messages[0].content).not.toContain(observation.value);
});
it.each(["兴趣", "表达方式"])(
  "rejects a user assertion in the reflection field %s without remapping it",
  async (field) => {
    const f = fixture("valid", { ...observation, field });
    expect((await probe(host, f.stream, f.transport)).stage).toBe("invalid_analysis");
    expect(f.requests).toHaveLength(2);
  },
);
it.each([
  ["invalid", "invalid_analysis"],
  ["ignore", "no_claim"],
] as const)("stops before recall on %s analysis", async (mode, stage) => {
  const f = fixture(mode);
  expect((await probe(host, f.stream, f.transport)).stage).toBe(stage);
  expect(f.requests).toHaveLength(2);
});
it.effect.each(
  Object.entries({
    catalog: "model_mismatch",
    quota: "local_http_429",
    redirect: "model_mismatch",
    repeat: "unexpected_request",
    disconnect: "incomplete_stream",
    tools: "unexpected_output",
    effort: "unexpected_output",
    length: "unexpected_output",
    total: "unverified_usage",
    cache: "unverified_usage",
    unmetered: "unverified_usage",
  }).map(([mode, error]) => ({ mode, error })),
)("stops after $mode without a fallback or retry", ({ mode, error }) =>
  Effect.gen(function* () {
    const f = fixture(mode);
    const pi = localPi(
      host,
      f.stream,
      () => {},
      () => {},
      f.transport,
    );
    const turn = yield* pi.respond(persona, []);
    expect(turn).toEqual({ error });
    expect(yield* pi.analyze(1, "", "")).toEqual({ error: "local_paused" });
    expect(f.requests.length).toBe(mode === "catalog" ? 0 : 1);
  }),
);
it("never accepts a remote URL or a custom port", () => {
  const f = fixture();
  for (const address of ["example.org", "172.18.1.1:3000", "172.18.1.1@localhost", "127.0.0.1"])
    expect(() =>
      localPi(
        address,
        f.stream,
        () => {},
        () => {},
        f.transport,
      ),
    ).toThrow();
});
it.effect("bounds local generation even if called directly after the synthetic sequence", () =>
  Effect.gen(function* () {
    const f = fixture();
    const pi = localPi(
      host,
      f.stream,
      () => {},
      () => {},
      f.transport,
    );
    yield* pi.respond(persona, []);
    yield* pi.analyze(1, "", "");
    yield* pi.respond(persona, []);
    expect(yield* pi.respond(persona, [])).toEqual({ error: "local_paused" });
    expect(f.requests).toHaveLength(3);
  }),
);

const selection: Discovery["selected"] = {
  instanceId: "codex" as Discovery["selected"]["instanceId"],
  model: "example",
  options: [{ id: "reasoningEffort", value: "medium" }],
};
const quota = {
  limitId: "codex",
  primary: { usedPercent: 1 },
  spendControlReached: false,
  planType: "pro",
  credits: { hasCredits: false, unlimited: false },
};
const snapshot: Discovery = {
  driver: "codex",
  selected: selection,
  account: { type: "chatgpt", planType: "pro" },
  limits: { accountId: "sample", ordinaryUsageAllowed: true, rateLimits: quota },
  models: [
    { model: "example", hidden: false, supportedReasoningEfforts: [{ reasoningEffort: "medium" }] },
  ],
};
const check = (patch: Partial<Discovery>) =>
  inspectCodex({ selection, plan: "pro", accountId: "sample" }, { ...snapshot, ...patch });
it("matches Lio's native selection and discovery results without granting permission to run Codex", () => {
  expect(check({})).toEqual({
    status: "offline_match_only",
    canInvoke: false,
    model: "example",
    effort: "medium",
  });
  for (const selected of [
    { ...selection, model: "other" },
    { ...selection, options: [] },
    { ...selection, instanceId: "second" as typeof selection.instanceId },
    { ...selection, options: [{ id: "reasoningEffort", value: "high" }] },
  ])
    expect(check({ selected }).status).toBe("target_unavailable");
  expect(check({ models: [] }).status).toBe("target_unavailable");
  expect(check({ account: { type: "apiKey" } }).status).toBe("account_unavailable");
  expect(check({ limits: { ...snapshot.limits, accountId: "other" } }).status).toBe(
    "account_unavailable",
  );
});
it("holds on unknown, exhausted or conflicting billing evidence", () => {
  for (const change of [
    { ordinaryUsageAllowed: false },
    { rateLimits: {} },
    { rateLimitsByLimitId: { codex: { ...quota, rateLimitReachedType: "rate_limit_reached" } } },
    { rateLimits: { ...quota, secondary: { usedPercent: 100 } } },
    { rateLimits: { ...quota, credits: { hasCredits: true, unlimited: false } } },
    { rateLimits: { ...quota, normalModelSlug: "different" } },
  ])
    expect(check({ limits: { ...snapshot.limits, ...change } }).status).toBe(
      "quota_or_billing_unverified",
    );
});
