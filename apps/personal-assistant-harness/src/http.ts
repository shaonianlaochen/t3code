import type { Limits } from "./limits.ts";
import type { Memory } from "./memory/store.ts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Mac from "effect/crypto/Mac";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse as Response,
} from "effect/http";
import { type Chat } from "./chat.ts";
import { Failure } from "./config.ts";

// M1 accepted compact UUIDs and did not constrain version or variant bits.
const canonicalId = (id: string) =>
  id
    .toLowerCase()
    .replace(/^urn:uuid:|^\{(.+)\}$/, "$1")
    .replace(
      /^([a-f0-9]{8})([a-f0-9]{4})([a-f0-9]{4})([a-f0-9]{4})([a-f0-9]{12})$/,
      "$1-$2-$3-$4-$5",
    );
const uuid = Schema.String.check(
  Schema.makeFilter((id) => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(canonicalId(id))),
);
const empty = Schema.Record(Schema.String, Schema.Never);
const phrase = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(512));
const searchInput = Schema.Struct({ q: phrase });
const manualInput = Schema.Struct({
  kind: Schema.Literals(["fact", "preference", "relationship", "experience", "goal"]),
  slot: Schema.Trim.check(Schema.isPattern(/^[\p{L}\p{N}_-]{1,48}$/u)),
  value: phrase,
});
const correction = Schema.Struct({ value: phrase });
const restoreInput = Schema.Struct({
  id: uuid,
  head: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  confirm: Schema.Literal(true),
});
const createInput = Schema.Struct({ persona_id: Schema.String });
const sendInput = Schema.Struct({
  request_id: uuid,
  text: Schema.Trim.check(
    Schema.isMinLength(1),
    Schema.makeFilter((text) => Array.from(text).length <= 16000),
  ),
});
const isFailure = Schema.is(Failure);
const invalid = new Failure({ status: 422, detail: "invalid_request" });
const decodeId = Schema.decodeUnknownEffect(uuid);
const conversationId = HttpRouter.params.pipe(
  Effect.flatMap((params) => decodeId(params.id)),
  Effect.map(canonicalId),
  Effect.mapError(() => invalid),
);
const body = <S extends Schema.Decoder<unknown>>(schema: S) =>
  HttpServerRequest.HttpServerRequest.pipe(
    Effect.flatMap((request) => request.json),
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.kibibytes(256)),
    Effect.flatMap(Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })),
    Effect.mapError(() => invalid),
  );

export function routes(
  chat: Chat,
  token: Redacted.Redacted<string>,
  memory: Memory,
  limits: Limits,
) {
  const encoder = new TextEncoder();
  const expected = encoder.encode(`Bearer ${Redacted.value(token)}`);
  const secure = Effect.fn("Http.authorized")(
    function* <E, R>(action: Effect.Effect<Response.HttpServerResponse, E, R>) {
      const { headers } = yield* HttpServerRequest.HttpServerRequest;
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(headers.host ?? ""))
        return Response.text("Invalid host header", { status: 400 });
      if (!Mac.timingSafeEqual(expected, encoder.encode(headers.authorization ?? ""))) {
        return Response.jsonUnsafe({ detail: "unauthorized" }, { status: 401 });
      }
      yield* memory.guard;
      return yield* action;
    },
    Effect.catch((error) =>
      Effect.succeed(
        isFailure(error)
          ? Response.jsonUnsafe({ detail: error.detail }, { status: error.status })
          : Response.jsonUnsafe({ detail: "internal_error" }, { status: 500 }),
      ),
    ),
  );
  const scoped = <A, E, R>(action: (scope: string, id: string) => Effect.Effect<A, E, R>) =>
    secure(
      Effect.gen(function* () {
        const { scope, id } = yield* HttpRouter.params;
        if (!scope || !chat.personas.some((p) => p.id === scope))
          return yield* new Failure({ status: 404, detail: "persona_not_found" });
        return Response.jsonUnsafe(yield* action(scope, id ?? ""));
      }),
    );
  const root = "/v1/personas/:scope";
  const denials = `${root}/reflection-denials` as const;
  const records = `${root}/memories`;
  const change = (action: "approved" | "rolled_back") =>
    scoped((scope, id) =>
      Effect.gen(function* () {
        yield* body(empty);
        return yield* memory.transaction(memory.revise(scope, id, action));
      }),
    );
  return Layer.mergeAll(
    HttpRouter.add(
      "GET",
      "/v1/limits",
      secure(Effect.map(limits.report, (value) => Response.jsonUnsafe(value))),
    ),
    HttpRouter.add(
      "GET",
      `${root}/core`,
      scoped((scope) => chat.core.list(scope)),
    ),
    HttpRouter.add(
      "POST",
      `${root}/core/rollback`,
      scoped((scope) =>
        Effect.gen(function* () {
          const { expected, target } = yield* body(Schema.Struct({ expected: uuid, target: uuid }));
          return yield* memory.transaction(chat.core.rollback(scope, expected, target));
        }),
      ),
    ),
    HttpRouter.add(
      "POST",
      records,
      scoped((scope) =>
        Effect.gen(function* () {
          const x = yield* body(manualInput);
          return yield* memory.transaction(
            memory.remember(scope, { ...x, slot: "手记：" + x.slot }),
          );
        }),
      ),
    ),
    HttpRouter.add(
      "GET",
      denials,
      scoped((scope) => memory.denials(scope)),
    ),
    HttpRouter.add(
      "GET",
      records,
      scoped((scope) => memory.list(scope)),
    ),
    HttpRouter.add(
      "GET",
      `${records}/:id/sources`,
      scoped((scope, id) => memory.transaction(memory.sources(scope, id))),
    ),
    HttpRouter.add(
      "POST",
      `${root}/search`,
      scoped((scope) =>
        Effect.gen(function* () {
          const { q } = yield* body(searchInput);
          return yield* memory.transaction(memory.search(scope, q));
        }),
      ),
    ),
    HttpRouter.add(
      "POST",
      `${root}/dream`,
      scoped(() => Effect.andThen(body(empty), memory.drain)),
    ),
    HttpRouter.add(
      "PATCH",
      `${records}/:id`,
      scoped((scope, id) =>
        Effect.gen(function* () {
          const { value } = yield* body(correction);
          return yield* memory.transaction(memory.correct(scope, id, value));
        }),
      ),
    ),
    HttpRouter.add(
      "DELETE",
      `${records}/:id`,
      scoped((scope, id) => memory.transaction(memory.forget(scope, id))),
    ),
    HttpRouter.add(
      "GET",
      `${root}/revisions`,
      scoped((scope) => memory.revisions(scope)),
    ),
    HttpRouter.add("POST", `${root}/revisions/:id/approve`, change("approved")),
    HttpRouter.add("POST", `${root}/revisions/:id/rollback`, change("rolled_back")),
    HttpRouter.add(
      "GET",
      `${root}/export`,
      scoped((scope) => memory.transaction(memory.export(scope))),
    ),
    HttpRouter.add(
      "POST",
      `${root}/backups`,
      scoped((scope) => Effect.andThen(body(empty), memory.transaction(memory.backup(scope)))),
    ),
    HttpRouter.add(
      "POST",
      `${root}/restores`,
      scoped((scope) =>
        Effect.gen(function* () {
          const { id, head } = yield* body(restoreInput);
          return yield* memory.transaction(memory.restore(scope, id, head));
        }),
      ),
    ),
    HttpRouter.add(
      "GET",
      "/v1/personas",
      secure(Effect.map(chat.currentPersonas, (rows) => Response.jsonUnsafe(rows))),
    ),
    HttpRouter.add(
      "POST",
      "/v1/conversations",
      secure(
        Effect.gen(function* () {
          const input = yield* body(createInput);
          return Response.jsonUnsafe(yield* chat.create(input.persona_id), { status: 201 });
        }),
      ),
    ),
    HttpRouter.add(
      "GET",
      "/v1/conversations/:id",
      secure(
        Effect.gen(function* () {
          return Response.jsonUnsafe(yield* chat.history(yield* conversationId));
        }),
      ),
    ),
    HttpRouter.add(
      "POST",
      "/v1/conversations/:id/messages",
      secure(
        Effect.gen(function* () {
          const id = yield* conversationId;
          const input = yield* body(sendInput);
          const turn = yield* chat.send(id, canonicalId(input.request_id), input.text);
          const status = { pending: 202, completed: 200, failed: 502, interrupted: 409 }[
            turn.state
          ];
          return Response.jsonUnsafe(turn, { status });
        }),
      ),
    ),
    HttpRouter.add(
      "GET",
      "/v1/usage",
      secure(Effect.map(chat.usage, (rows) => Response.jsonUnsafe(rows))),
    ),
  );
}
