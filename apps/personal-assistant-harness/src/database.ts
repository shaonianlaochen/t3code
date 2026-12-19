// @effect-diagnostics nodeBuiltinImport:off -- The legacy Linux flock must retain its descriptor across the helper's exit.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { memoryTables, sharedContext } from "./memory/schema.ts";

const tables = [
  `CREATE TABLE IF NOT EXISTS core_versions(
    id TEXT PRIMARY KEY,scope TEXT NOT NULL,snapshot TEXT NOT NULL,action TEXT NOT NULL CHECK(action IN ('import','configure','rollback')),
    prior TEXT REFERENCES core_versions(id),restored_from TEXT REFERENCES core_versions(id),created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) STRICT`,
  "CREATE INDEX IF NOT EXISTS persona_versions ON core_versions(scope)",
  `CREATE TABLE IF NOT EXISTS model_attempts(
    purpose TEXT NOT NULL,seq INTEGER NOT NULL,model TEXT NOT NULL,tokens INTEGER NOT NULL,micros INTEGER NOT NULL,
    state TEXT NOT NULL,usage TEXT,actual_model TEXT,created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(purpose,seq)
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY, persona TEXT NOT NULL, provider TEXT NOT NULL,
    model TEXT NOT NULL, effort TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS turns (
    seq INTEGER PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
    request_id TEXT NOT NULL, user_text TEXT NOT NULL, assistant_text TEXT,
    state TEXT NOT NULL CHECK(state IN ('pending','completed','failed','interrupted')),
    error TEXT, response_id TEXT, actual_model TEXT,
    usage TEXT CHECK(usage IS NULL OR json_valid(usage)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (conversation_id, request_id)
  ) STRICT`,
  "CREATE INDEX IF NOT EXISTS history ON turns(conversation_id, seq)",
  "CREATE UNIQUE INDEX IF NOT EXISTS active_turn ON turns(conversation_id) WHERE state='pending'",
];

export const openDatabase = Effect.fn("Harness.openDatabase")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
  const descriptor = yield* Effect.acquireRelease(
    Effect.try({
      try: () => NodeFS.openSync(path.join(directory, "sessions.lock"), "a", 0o600),
      catch: () => "lock_unavailable" as const,
    }),
    (fd) => Effect.sync(() => NodeFS.closeSync(fd)),
  );
  const lock = NodeChildProcess.spawnSync("/usr/bin/flock", ["--nonblock", "3"], {
    env: {},
    stdio: ["ignore", "ignore", "ignore", descriptor],
  });
  if (lock.status !== 0)
    return yield* Effect.fail(lock.error ? "flock_unavailable" : "directory_busy");
  const context = yield* Layer.build(
    NodeSqliteClient.layer({
      filename: path.join(directory, "sessions.sqlite3"),
      writerWorker: true,
    }),
  );
  const sql = Context.get(context, SqlClient.SqlClient);
  const [version] = yield* sql<{ user_version: number }>`PRAGMA user_version`;
  if (!version || version.user_version < 0 || version.user_version > 6)
    return yield* Effect.fail("unsupported_database_version");
  const [mode] = yield* sql<{ journal_mode: string }>`PRAGMA journal_mode=WAL`;
  if (mode?.journal_mode !== "wal") return yield* Effect.fail("wal_unavailable");
  yield* sql`PRAGMA foreign_keys=ON`;
  yield* sql`PRAGMA synchronous=FULL`;
  yield* sql`CREATE VIRTUAL TABLE temp.fts_probe USING fts5(body, tokenize='trigram')`;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      for (const statement of [...tables, ...memoryTables]) yield* sql.unsafe(statement);
      // v2 tracked dependencies but no per-slot cutoffs. Keep the transcript, distrust old
      // references in personas that have already changed memory or approved a revision.
      if (version.user_version === 2) {
        yield* sql`ALTER TABLE memory_vault ADD COLUMN head TEXT`;
        yield* sql`INSERT INTO context_fences
          SELECT l.tag,max(l.seq) FROM turn_links l JOIN turns t USING(seq)
          JOIN conversations c ON c.id=t.conversation_id JOIN memory_heads h ON h.scope=(c.persona ->> '$.id')
          WHERE h.epoch>0 GROUP BY l.tag`;
        yield* sql`INSERT INTO turn_links SELECT DISTINCT seq,${sharedContext} FROM turn_links`;
      }
      if (version.user_version < 4) {
        yield* sql`ALTER TABLE conversations ADD COLUMN core_id TEXT REFERENCES core_versions(id)`;
        yield* sql`ALTER TABLE evidence ADD COLUMN basis TEXT`;
        yield* sql`ALTER TABLE evidence ADD COLUMN act TEXT`;
        // Prior extractors did not track retractions. Preserve sources for review, not recall.
        yield* sql`UPDATE claims SET state='disputed' WHERE origin='user' AND state='active'`;
        yield* sql`INSERT OR IGNORE INTO memory_dependencies
          SELECT c.scope,c.id,l.tag FROM claims c JOIN evidence e ON c.id=e.claim
          JOIN turns t ON t.conversation_id=e.conversation AND t.request_id=e.request
          JOIN turn_links l USING(seq) WHERE c.origin='feedback' AND l.tag!=${sharedContext}`;
        yield* sql`INSERT OR IGNORE INTO memory_dependencies SELECT c.scope,c.id,'legacy-erasure'
          FROM claims c JOIN evidence e ON c.id=e.claim JOIN turns t
          ON e.conversation=t.conversation_id AND e.request=t.request_id
          WHERE t.error='forgotten' AND c.origin!='confirmed'`;
        yield* sql`INSERT OR REPLACE INTO context_fences
          SELECT l.tag,(SELECT max(seq) FROM turns) FROM turn_links l
          JOIN turns t USING(seq) JOIN evidence e ON t.conversation_id=e.conversation AND t.request_id=e.request
          JOIN claims c ON c.id=e.claim WHERE c.state='disputed' AND l.tag!=${sharedContext} GROUP BY l.tag`;
      }
      if (version.user_version < 5) {
        yield* sql`ALTER TABLE evidence ADD COLUMN quote_start INTEGER`;
        yield* sql`ALTER TABLE evidence ADD COLUMN basis_start INTEGER`;
        yield* sql`ALTER TABLE evidence ADD COLUMN ref_tags TEXT`;
        // A legacy whole-turn quote cannot prove which portion survived an earlier erase.
        yield* sql`UPDATE evidence SET quote='',basis=NULL WHERE conversation IS NOT NULL AND EXISTS
          (SELECT 1 FROM turns t WHERE t.conversation_id=evidence.conversation AND t.request_id=evidence.request AND t.error='forgotten')`;
        yield* sql`UPDATE evidence AS e SET quote=CASE WHEN instr(e.quote,c.value)>0 THEN c.value ELSE '' END,
            basis=NULL FROM claims c WHERE c.id=e.claim AND e.conversation IS NOT NULL AND
            (c.origin!='feedback' OR NOT EXISTS(SELECT 1 FROM turns t WHERE t.conversation_id=e.conversation
              AND t.request_id=e.request AND t.error IS NULL AND e.quote=t.user_text AND
              (e.basis IS NULL OR instr(t.assistant_text,e.basis)>0)))`;
        yield* sql`UPDATE turns SET user_text='' WHERE error='forgotten'`;
      }
      // Older v5 writers marked the first occurrence of a fragment, even
      // when several speakers used it. Never infer UTF-16 indices in SQL.
      if (version.user_version === 5) {
        yield* sql`UPDATE evidence AS e SET quote_start=NULL FROM turns t
          WHERE e.conversation=t.conversation_id AND e.request=t.request_id
          AND e.act IN ('review','deny') AND e.quote_start IS NOT NULL AND t.error IS NULL
          AND instr(substr(t.user_text,instr(t.user_text,e.quote)+1),e.quote)>0`;
        yield* sql`UPDATE evidence AS e SET basis_start=NULL FROM turns t
          WHERE e.conversation=t.conversation_id AND e.request=t.request_id
          AND e.basis_start IS NOT NULL AND t.error IS NULL
          AND instr(substr(t.assistant_text,instr(t.assistant_text,e.basis)+1),e.basis)>0`;
      }
      if (version.user_version < 6) {
        const fields = yield* sql<{ name: string }>`PRAGMA table_info(claims)`;
        if (!fields.some((c) => c.name === "isolation"))
          yield* sql`ALTER TABLE claims ADD COLUMN isolation TEXT`;
        const cols = yield* sql<{ name: string }>`PRAGMA table_info(revisions)`;
        if (!cols.some((c) => c.name === "support"))
          yield* sql`ALTER TABLE revisions ADD COLUMN support TEXT CHECK(support IS NULL OR json_valid(support))`;
      }
      const turnFields = yield* sql<{ name: string }>`PRAGMA table_info(turns)`;
      if (!turnFields.some((c) => c.name === "memory_receipt"))
        yield* sql`ALTER TABLE turns ADD COLUMN memory_receipt TEXT CHECK(memory_receipt IS NULL OR json_valid(memory_receipt))`;
      yield* sql`PRAGMA user_version=6`;
      yield* sql`UPDATE turns SET state='interrupted',error='outcome_unknown' WHERE state='pending'`;
    }),
  );
  return sql;
});
