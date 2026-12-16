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
  if (!version || version.user_version < 0 || version.user_version > 3)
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
      yield* sql`PRAGMA user_version=3`;
      yield* sql`UPDATE turns SET state='interrupted',error='outcome_unknown' WHERE state='pending'`;
    }),
  );
  return sql;
});
