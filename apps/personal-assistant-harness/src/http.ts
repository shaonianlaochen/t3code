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

export function routes(chat: Chat, token: Redacted.Redacted<string>) {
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
  return Layer.mergeAll(
    HttpRouter.add(
      "GET",
      "/v1/personas",
      secure(Effect.succeed(Response.jsonUnsafe(chat.personas))),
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
