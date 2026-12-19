import { readReceipt, receipt } from "./memory/receipt.ts";
import { makeCore } from "./core.ts";
import type { Memory } from "./memory/store.ts";
import { sharedContext } from "./memory/schema.ts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as SqlClient from "effect/sql/SqlClient";
import { Failure, Persona, type ConversationSettings } from "./config.ts";
import { Usage, type Message, type Result } from "./responses.ts";

const personaJson = Schema.fromJsonString(Persona);
const readPersona = Schema.decodeEffect(personaJson);
const writePersona = Schema.encodeEffect(personaJson);
const writeUsage = Schema.encodeEffect(Schema.fromJsonString(Usage));

interface Session {
  persona: string;
  core_id: string;
  provider: string;
  model: string;
  effort: string | null;
}
interface Turn {
  seq: number;
  request_id: string;
  user_text: string;
  assistant_text: string | null;
  state: "pending" | "completed" | "failed" | "interrupted";
  error: string | null;
  actual_model: string | null;
  created_at: string;
}
const conflict = (detail: string) => new Failure({ status: 409, detail });

export const makeChat = Effect.fn("Chat.make")(function* (
  sql: SqlClient.SqlClient,
  settings: ConversationSettings,
  respond: (persona: Persona, input: readonly Message[], seq: number) => Effect.Effect<Result>,
  memory: Memory,
) {
  const random = yield* SecureRandom.SecureRandom;
  const { chat, personas } = settings;
  const core = yield* makeCore(sql, personas);
  const share = chat.provider === "mock" || settings.memory?.share_with_model === true;
  const create = Effect.fn("Chat.create")(function* (personaId: string) {
    const configured = personas.find((p) => p.id === personaId);
    if (!configured) return yield* new Failure({ status: 404, detail: "persona_not_found" });
    const { persona, id: coreId } = yield* core.current(personaId);
    const id = yield* random.uuidV4();
    const snapshot = yield* writePersona(persona);
    yield* sql`INSERT INTO conversations(id,persona,provider,model,effort,core_id)
      VALUES(${id},${snapshot},${chat.provider},${chat.model},${chat.effort ?? null},${coreId})`;
    return { id };
  });
  const session = Effect.fn("Chat.session")(function* (id: string) {
    const [row] = yield* sql<Session>`SELECT * FROM conversations WHERE id=${id}`;
    if (!row) return yield* new Failure({ status: 404, detail: "conversation_not_found" });
    return { ...row, persona: yield* readPersona(row.persona) };
  });
  const turns = (id: string, key?: string) => sql<Turn>`
    SELECT seq,request_id,user_text,assistant_text,state,error,actual_model,created_at
    FROM turns WHERE conversation_id=${id} ${key ? sql`AND request_id=${key}` : sql``}
    ORDER BY seq`;
  const history = Effect.fn("Chat.history")(function* (id: string) {
    const { persona, core_id } = yield* session(id);

    const rows = yield* sql<
      Turn & { memory_receipt: string | null }
    >`SELECT seq,request_id,user_text,assistant_text,state,error,actual_model,created_at,memory_receipt FROM turns WHERE conversation_id=${id} ORDER BY seq`;
    return {
      id,
      core_id,
      persona_id: persona.id,
      name: persona.name,
      turns: rows.map(({ memory_receipt: _, ...turn }) => turn),
      memory_receipts: rows.map(({ seq, request_id, error, memory_receipt }) => ({
        seq,
        request_id,
        ...readReceipt(error === "forgotten" ? null : memory_receipt),
      })),
    };
  });
  const begin = Effect.fn("Chat.begin")(function* (id: string, key: string, text: string) {
    const row = yield* session(id);
    const [previous] = yield* turns(id, key);
    if (previous) {
      if (previous.user_text !== text) return yield* conflict("request_id_reused");
      return { previous };
    }
    if (
      row.provider !== chat.provider ||
      row.model !== chat.model ||
      row.effort !== (chat.effort ?? null)
    )
      return yield* conflict("target_changed");
    const pending = yield* sql`SELECT 1 FROM turns WHERE conversation_id=${id} AND state='pending'`;
    if (pending.length) return yield* conflict("conversation_busy");
    const scope = row.persona.id;
    const epoch = yield* memory.epoch(scope);
    const turnsForHistory = yield* sql<{ seq: number; user_text: string; assistant_text: string }>`
      SELECT seq,user_text,assistant_text FROM turns WHERE conversation_id=${id}
      ${share ? sql`` : sql`AND NOT EXISTS (SELECT 1 FROM turn_links WHERE seq=turns.seq AND tag=${sharedContext})`}
      AND NOT EXISTS (SELECT 1 FROM turn_links l JOIN context_fences f USING(tag)
        WHERE l.seq=turns.seq AND l.seq<=f.through_seq)
      AND NOT EXISTS (SELECT 1 FROM reflection_denials WHERE seq=turns.seq)
      AND state='completed' AND assistant_text IS NOT NULL ORDER BY seq DESC LIMIT ${chat.history_turns ?? 12}`;
    const recent = turnsForHistory.filter((t) =>
      memory.canReplay(scope, t.user_text, t.assistant_text),
    );
    const [inserted] = yield* sql<{
      seq: number;
    }>`INSERT INTO turns(conversation_id,request_id,user_text,state) VALUES(${id},${key},${text},'pending') RETURNING seq`;
    const input: Message[] = [];
    for (const turn of recent.toReversed()) {
      input.push(
        { role: "user", content: turn.user_text },
        { role: "assistant", content: turn.assistant_text },
      );
    }
    input.push({ role: "user", content: text });
    const seq = inserted!.seq;
    const extra = yield* memory.context(
      scope,
      text,
      seq,
      recent.map((t) => t.seq),
      share,
    );
    let reference = extra;

    let persona = row.persona;
    if (settings.memory?.analyze_with_model) {
      const note =
        "记忆处理在回复之后异步进行。涉及记忆变更时只能确认收到，不可声称已写入、更新、撤回或删除。以系统回执为准。";
      if (chat.provider === "pi")
        persona = { ...persona, instructions: persona.instructions + "\n" + note };
      else if (extra) reference = note + extra;
      else input.unshift({ role: "developer", content: note });
    }
    if (reference) input.unshift({ role: "user", content: reference });
    return {
      persona,
      input,
      scope,
      seq,
      epoch,
    };
  });
  const finish = Effect.fn("Chat.finish")(function* (id: string, key: string, result: Result) {
    const usage = result.usage ? yield* writeUsage(result.usage) : null;

    const skipped = result.error
      ? "chat_failed"
      : chat.provider !== "mock" && !result.usage
        ? "unmetered"
        : "disabled";
    yield* sql`UPDATE turns SET memory_receipt=${receipt("skipped", "skipped", skipped)},state=${result.error ? "failed" : "completed"},assistant_text=${result.text ?? null},
      error=${result.error ?? null},response_id=${result.responseId ?? null},actual_model=${result.model ?? null},usage=${usage}
      WHERE conversation_id=${id} AND request_id=${key} AND state='pending'`;
  });
  const send = Effect.fn("Chat.send")(function* (id: string, key: string, text: string) {
    // A disconnect may interrupt the upstream request, never the two durable transitions.
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const context = yield* sql.withTransaction(begin(id, key, text));
        if (context.previous) return context.previous;
        const exit = yield* Effect.exit(
          restore(respond(context.persona, context.input, context.seq)),
        );
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const result: Result = Exit.isSuccess(exit) ? exit.value : { error: "outcome_unknown" };
            const valid = (yield* memory.epoch(context.scope)) === context.epoch;
            yield* finish(
              id,
              key,
              valid ? result : { error: "context_changed", usage: result.usage },
            );
            if (valid && !result.error && (chat.provider === "mock" || result.usage))
              yield* memory.enqueue(context.scope, context.seq);
          }),
        );
        yield* memory.notify;
        const [turn] = yield* turns(id, key);
        if (!turn) return yield* Effect.die("lost turn");
        return turn;
      }),
    );
  });
  const usage = sql`SELECT provider,model AS requested_model,effort,actual_model,
    count(*) AS turns, count(*) FILTER(WHERE state='completed') AS completed,
    count(*) FILTER(WHERE state='failed') AS failed,
    count(*) FILTER(WHERE state='interrupted') AS interrupted,
    count(*) FILTER(WHERE state='pending') AS pending,
    count(usage) AS metered,
    sum(usage ->> '$.input_tokens') AS input_tokens,
    sum(usage ->> '$.output_tokens') AS output_tokens,
    sum(usage ->> '$.input_tokens_details.cached_tokens') AS cached_tokens,
    sum(usage ->> '$.input_tokens_details.cache_write_tokens') AS cache_write_tokens,
    sum(usage ->> '$.output_tokens_details.reasoning_tokens') AS reasoning_tokens
    FROM turns JOIN conversations ON conversation_id=conversations.id
    GROUP BY provider,model,effort,actual_model ORDER BY provider,model,effort,actual_model`;
  return {
    core,
    create,
    history,
    send,
    usage,
    personas,
    currentPersonas: Effect.forEach(personas, ({ id }) =>
      core.current(id).pipe(Effect.map(({ persona }) => ({ id, name: persona.name }))),
    ),
  };
});
export type Chat = Effect.Success<ReturnType<typeof makeChat>>;
