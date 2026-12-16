import { makeLimits } from "./limits.ts";
import { makeMemory } from "./memory/store.ts";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { makeChat } from "./chat.ts";
import type { Settings } from "./config.ts";
import { openDatabase } from "./database.ts";
import { routes } from "./http.ts";
import { makeResponder } from "./responses.ts";

export const runtime = Effect.fn("Harness.runtime")(function* (
  settings: Settings,
  directory: string,
  token: Redacted.Redacted<string>,
  key?: Redacted.Redacted<string>,
) {
  if (!/^[!-~]{32,}$/.test(Redacted.value(token)))
    return yield* Effect.fail("invalid HARNESS_LOCAL_TOKEN");
  const sql = yield* openDatabase(directory);
  const limits = makeLimits(sql, settings);
  const { respond, analyze } = yield* makeResponder(settings.chat, limits, key);
  const memory = yield* makeMemory(
    sql,
    directory,
    settings.memory?.analyze_with_model ? analyze : undefined,
    settings,
  );
  return routes(yield* makeChat(sql, settings, respond, memory), token, memory, limits);
});
