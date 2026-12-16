import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { parse } from "smol-toml";

const text = Schema.Trim.check(Schema.isMinLength(1));
export const Persona = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z0-9_-]{1,64}$/)),
  name: text,
  instructions: text,
});
export type Persona = typeof Persona.Type;

const Settings = Schema.Struct({
  memory: Schema.optionalKey(Schema.Struct({ share_with_model: Schema.Boolean })),
  chat: Schema.Struct({
    provider: Schema.Literals(["openai", "mock"]),
    model: text,
    effort: Schema.optionalKey(Schema.Literals(["low", "medium", "high"])),
    max_output_tokens: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 16, maximum: 32768 })),
    ),
    history_turns: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })),
    ),
  }),
  personas: Schema.NonEmptyArray(Persona),
}).check(
  Schema.makeFilter(({ chat, personas }) => {
    if (new Set(personas.map((p) => p.id)).size !== personas.length) return "duplicate persona";
    return chat.provider === "mock"
      ? chat.model === "echo" && chat.effort === undefined
      : chat.model !== "echo" && chat.effort !== undefined;
  }),
);
export type Settings = typeof Settings.Type;

const decode = Schema.decodeUnknownEffect(Settings, { onExcessProperty: "error" });
export const settingsFromToml = (source: string) =>
  Effect.try({ try: () => parse(source), catch: () => "invalid_toml" as const }).pipe(
    Effect.flatMap(decode),
    Effect.mapError(() => "invalid_settings" as const),
  );

export class Failure extends Schema.TaggedError<Failure, { readonly brand: unique symbol }>()(
  "Failure",
  {
    status: Schema.Int,
    detail: Schema.String,
  },
) {}
