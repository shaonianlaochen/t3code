import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { Settings } from "./config.ts";
import type { Result } from "./responses.ts";

const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
export type Purpose = "chat" | "analysis";
export function makeLimits(sql: SqlClient.SqlClient, settings: Settings) {
  const limits = settings.limits;
  const output = settings.chat.max_output_tokens ?? 1024;
  const totals = sql<{
    requests: number;
    tokens: number;
    micros: number;
    blocked: number;
  }>`SELECT count(*) requests,
    coalesce(sum(tokens),0) tokens,coalesce(sum(micros),0) micros,
    count(*) FILTER(WHERE state='overrun') blocked FROM model_attempts`;
  const report = Effect.gen(function* () {
    const [reserved] = yield* totals;
    const usage = yield* sql`SELECT purpose,model,actual_model,state,count(*) requests,
      sum(usage ->> '$.input_tokens') input_tokens,sum(usage ->> '$.output_tokens') output_tokens
      FROM model_attempts GROUP BY purpose,model,actual_model,state`;
    return { limits: limits ?? null, reserved, usage };
  });
  const reserve = Effect.fn("Limits.reserve")(function* (
    purpose: Purpose,
    seq: number,
    bytes: number,
  ) {
    if (!limits || bytes + 1024 > limits.max_input_tokens) return false;
    const tokens = limits.max_input_tokens + output;
    const micros =
      limits.max_input_tokens * limits.input_usd_per_million +
      output * limits.output_usd_per_million;
    const [used] = yield* totals;
    if (
      !used ||
      used.blocked ||
      used.requests >= limits.requests ||
      used.tokens + tokens > limits.tokens ||
      used.micros + micros > limits.budget_microusd
    )
      return false;
    const inserted =
      yield* sql`INSERT OR IGNORE INTO model_attempts(purpose,seq,model,tokens,micros,state)
      VALUES(${purpose},${seq},${settings.chat.model},${tokens},${micros},'reserved') RETURNING seq`;
    return inserted.length === 1;
  });
  // Never free a reservation on failure, cancellation, or an unknown outcome.
  const call = Effect.fn("Limits.call")(
    function* (purpose: Purpose, seq: number, bytes: number, send: Effect.Effect<Result>) {
      if (!(yield* sql.withTransaction(reserve(purpose, seq, bytes))))
        return { error: "limit_reached" } as Result;
      const result = yield* send;
      const u = result.usage;
      const over = u && (u.input_tokens > limits!.max_input_tokens || u.output_tokens > output);
      const state = over ? "overrun" : (result.error ?? (u ? "completed" : "unmetered"));
      yield* sql`UPDATE model_attempts SET state=${state},actual_model=${result.model ?? null},usage=${u ? yield* encode(u) : null}
      WHERE purpose=${purpose} AND seq=${seq}`;
      return over ? { error: "usage_overrun", usage: u } : result;
    },
    Effect.orElseSucceed((): Result => ({ error: "limits_unavailable" })),
  );
  return { report, call };
}
export type Limits = ReturnType<typeof makeLimits>;
