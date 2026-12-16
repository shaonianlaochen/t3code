import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as SqlClient from "effect/sql/SqlClient";
import { Failure, Persona } from "./config.ts";

const codec = Schema.fromJsonString(Persona);
const encode = Schema.encodeEffect(codec);
const decode = Schema.decodeEffect(codec);
interface Version {
  id: string;
  snapshot: string;
  prior: string | null;
  restored_from: string | null;
  action: "import" | "configure" | "rollback";
  created: string;
}

export const makeCore = Effect.fn("Core.make")(function* (
  sql: SqlClient.SqlClient,
  configured: readonly Persona[],
) {
  const current = Effect.fn("Core.current")(function* (scope: string) {
    const [row] =
      yield* sql<Version>`SELECT * FROM core_versions WHERE scope=${scope} ORDER BY rowid DESC LIMIT 1`;
    if (!row) return yield* new Failure({ status: 404, detail: "persona_not_found" });
    return { id: row.id, persona: yield* decode(row.snapshot) };
  });
  const append = Effect.fn("Core.append")(function* (
    scope: string,
    snapshot: string,
    action: Version["action"],
    target?: string,
  ) {
    const id = SecureRandom.uuidV4Unsafe();
    yield* sql`INSERT INTO core_versions(id,scope,snapshot,action,prior,restored_from)
      VALUES(${id},${scope},${snapshot},${action},(SELECT id FROM core_versions WHERE scope=${scope} ORDER BY rowid DESC LIMIT 1),${target ?? null})`;
    return { id };
  });
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const legacy = yield* sql<{
        persona: string;
      }>`SELECT DISTINCT persona FROM conversations WHERE core_id IS NULL`;
      for (const { persona } of legacy) {
        const item = yield* decode(persona);
        const { id } = yield* append(item.id, persona, "import");
        yield* sql`UPDATE conversations SET core_id=${id} WHERE persona=${persona} AND core_id IS NULL`;
      }
      for (const persona of configured) {
        const snapshot = yield* encode(persona);
        const [last] =
          yield* sql<Version>`SELECT snapshot FROM core_versions WHERE scope=${persona.id} AND action='configure' ORDER BY rowid DESC LIMIT 1`;
        if (last?.snapshot !== snapshot) yield* append(persona.id, snapshot, "configure");
      }
    }),
  );
  const list = Effect.fn("Core.list")(function* (scope: string) {
    const rows =
      yield* sql<Version>`SELECT * FROM core_versions WHERE scope=${scope} ORDER BY rowid`;
    return yield* Effect.forEach(rows, ({ snapshot, ...row }) =>
      decode(snapshot).pipe(Effect.map((persona) => ({ ...row, persona }))),
    );
  });
  const rollback = Effect.fn("Core.rollback")(function* (
    scope: string,
    expected: string,
    target: string,
  ) {
    const head = yield* current(scope);
    const [row] =
      yield* sql<Version>`SELECT snapshot FROM core_versions WHERE scope=${scope} AND id=${target}`;
    if (!row || head.id !== expected || expected === target)
      return yield* new Failure({ status: 409, detail: "stale_core" });
    return yield* append(scope, row.snapshot, "rollback", target);
  });
  return { current, list, rollback };
});
