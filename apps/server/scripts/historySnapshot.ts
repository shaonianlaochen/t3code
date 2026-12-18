import * as SqlMessageStorage from "effect/cluster/SqlMessageStorage";
import * as SqlRunnerStorage from "effect/cluster/SqlRunnerStorage";
import * as Layer from "effect/Layer";
import * as Equal from "effect/Equal";
import {
  ApplicationProjectEvent,
  ChatAttachment,
  isKnownOrchestrationV2EventType,
  UserInputAttachments,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeURL from "node:url";

import { attachmentRelativePath } from "../src/attachmentStore.ts";
import { pendingLegacyThreads } from "../src/orchestration-v2/legacy/pendingLegacyThreads.ts";
import { rebuildMessageSearch } from "../src/orchestration-v2/messageSearchIndex.ts";
import { migrationManifest, runMigrations } from "../src/persistence/Migrations.ts";

export class HistoryImportError extends Schema.TaggedError<HistoryImportError>()(
  "HistoryImportError",
  { reason: Schema.String },
) {}

export const reject = (reason: string) => new HistoryImportError({ reason });

// Retained events are a bounded window. The projections, including lazy V1 transcripts,
// are necessary even when no corresponding event is left.
const historyTables = [
  "projection_threads",
  "projection_thread_messages",
  "orchestration_events",
  "orchestration_v2_events",
  "orchestration_v2_legacy_imports",
  "orchestration_v2_projection_threads",
  "orchestration_v2_projection_messages",
  "orchestration_v2_projection_runs",
  "orchestration_v2_projection_run_attempts",
  "orchestration_v2_projection_nodes",
  "orchestration_v2_projection_plans",
  "orchestration_v2_projection_turn_items",
  "orchestration_v2_turn_item_positions",
  "orchestration_v2_projection_subagents",
  "orchestration_v2_projection_checkpoint_scopes",
  "orchestration_v2_projection_checkpoints",
  "orchestration_v2_projection_context_handoffs",
  "orchestration_v2_projection_context_transfers",
] as const;

// V1 no longer has a runtime decoder. Only accept events understood by the legacy migrations.
const legacyThreadEvents = new Set([
  "thread.created",
  "thread.meta-updated",
  "thread.turn-start-requested",
  "thread.session-set",
  "thread.message-sent",
  "thread.turn-interrupt-requested",
  "thread.turn-diff-completed",
  "thread.reverted",
  "thread.activity-appended",
  "thread.approval-response-requested",
  "thread.settled",
]);
const projectEvents = new Set<string>(
  ApplicationProjectEvent.members.map((member) => member.fields.type.literal),
);

const checkEvents = Effect.fn("HistorySnapshot.checkEvents")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const kinds = yield* sql<{ kind: string; version: number; type: string }>`
    SELECT aggregate_kind AS kind, application_event_version AS version, event_type AS type FROM src.orchestration_events
    UNION SELECT 'thread', 2, event_type FROM src.orchestration_v2_events`;
  for (const { kind, version, type } of kinds) {
    if (version !== 1 && version !== 2) return yield* reject("unsupported event");
    if (kind === "project" && projectEvents.has(type)) continue;
    if (
      kind === "thread" &&
      (version === 2 ? isKnownOrchestrationV2EventType(type) : legacyThreadEvents.has(type))
    )
      continue;
    return yield* reject("unsupported event");
  }
});

const checkInput = Effect.fn("HistorySnapshot.checkInput")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const schema = yield* sql<{ name: string; type: string; sql: string }>`
    SELECT name,type,sql FROM src.sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*'
    ORDER BY type,name`;
  const expected = yield* sql`
    SELECT name,type,sql FROM main.sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*'
    ORDER BY type,name`;
  const clustered = schema.some((row) => row.name.startsWith("cluster_"));
  if (
    !Equal.equals(
      schema,
      expected.filter((row) => clustered || !String(row.name).startsWith("cluster_")),
    )
  )
    return yield* reject("schema");
  if (migrationManifest.at(-1)?.[0] !== 120) return yield* reject("unsupported build");
  const ledgers = clustered
    ? ["effect_sql_migrations", "cluster_migrations", "cluster_runner_migrations"]
    : ["effect_sql_migrations"];
  for (const table of ledgers) {
    const actual =
      yield* sql`SELECT migration_id,name FROM src.${sql(table)} ORDER BY migration_id`;
    const required =
      yield* sql`SELECT migration_id,name FROM main.${sql(table)} ORDER BY migration_id`;
    if (!Equal.equals(actual, required)) return yield* reject("migrations");
  }
  const integrity = yield* sql<{ integrity_check: string }>`PRAGMA src.integrity_check`;
  if (
    integrity.length !== 1 ||
    integrity[0]?.integrity_check !== "ok" ||
    (yield* sql`PRAGMA src.foreign_key_check`).length
  )
    return yield* reject("integrity");
  if (
    (yield* sql`SELECT 1 FROM src.orchestration_v2_projection_threads t
    LEFT JOIN src.projection_projects p ON p.project_id=t.project_id WHERE p.project_id IS NULL
    UNION ALL SELECT 1 FROM src.orchestration_v2_projection_messages m
    LEFT JOIN src.orchestration_v2_projection_threads t ON t.thread_id=m.thread_id WHERE t.thread_id IS NULL
    UNION ALL SELECT 1 FROM src.projection_thread_messages m
    LEFT JOIN src.projection_threads t ON t.thread_id=m.thread_id WHERE t.thread_id IS NULL
    UNION ALL SELECT 1 FROM src.orchestration_v2_projection_threads t
    WHERE json_extract(t.payload_json,'$.lineage.rootThreadId') IS NOT NULL AND NOT EXISTS(
        SELECT 1 FROM src.orchestration_v2_projection_threads r
        WHERE r.thread_id=json_extract(t.payload_json,'$.lineage.rootThreadId'))
    UNION ALL SELECT 1 FROM src.orchestration_v2_projection_threads t
    WHERE json_extract(t.payload_json,'$.lineage.parentThreadId') IS NOT NULL AND NOT EXISTS(
        SELECT 1 FROM src.orchestration_v2_projection_threads p
        WHERE p.thread_id=json_extract(t.payload_json,'$.lineage.parentThreadId'))
    UNION ALL SELECT 1 FROM src.projection_threads t
    WHERE NOT EXISTS (SELECT 1 FROM src.projection_projects p WHERE p.project_id=t.project_id)
    UNION ALL SELECT 1 FROM src.orchestration_v2_legacy_imports l
    WHERE l.transcript_imported_at IS NULL AND NOT EXISTS (
      SELECT 1 FROM src.projection_threads v WHERE v.thread_id=l.thread_id)
    LIMIT 1`).length
  )
    return yield* reject("references");
});

// Imported records never become executable. Reject credential fields even in historical JSON.
const checkPayloads = Effect.fn("HistorySnapshot.checkPayloads")(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const table of ["projection_projects", ...historyTables]) {
    const fields = yield* sql<{
      name: string;
    }>`SELECT name FROM pragma_table_info(${table},'main') WHERE name GLOB '*_json'`;
    for (const { name } of fields) {
      if (table === "projection_projects" && name !== "default_model_selection_json") continue;
      if (
        (yield* sql`SELECT 1 FROM src.${sql(table)} AS row, json_tree(row.${sql(name)}) AS field
        WHERE lower(replace(replace(field.key,'_',''),'-','')) IN
         ('credential','credentials','bearertoken','secretref','authorization','accesstoken','refreshtoken','idtoken','token','secret','clientsecret','password','apikey','privatekey','cookie','setcookie','webhooksecret','webhooktoken')
         OR (field.type='text' AND (lower(field.value) LIKE '%bearer %' OR field.value LIKE '%PRIVATE KEY-----%'))
        LIMIT 1`).length
      )
        return yield* reject("sensitive history");
    }
  }
});

const decodeAttachments = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(ChatAttachment)),
);

const decodeAnswers = Schema.decodeUnknownEffect(Schema.fromJsonString(UserInputAttachments));

const referencedFiles = Effect.fn("HistorySnapshot.referencedFiles")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const files = new Map<string, number>();
  const rows = yield* sql<{ attachments: string }>`
    SELECT json_extract(payload_json,'$.attachments') AS attachments
    FROM src.orchestration_v2_projection_messages WHERE json_extract(payload_json,'$.attachments') IS NOT NULL
    UNION ALL SELECT attachments_json FROM src.projection_thread_messages WHERE attachments_json IS NOT NULL`;
  const answers = yield* sql<{ attachments: string }>`
    SELECT json_extract(payload_json,'$.questionAnswer.attachmentsByQuestionId') AS attachments
    FROM src.orchestration_v2_projection_turn_items
    WHERE type='user_input_request' AND json_extract(payload_json,'$.questionAnswer') IS NOT NULL`;
  const record = Effect.fnUntraced(function* (items: ReadonlyArray<ChatAttachment>) {
    for (const item of items) {
      const name = attachmentRelativePath(item);
      if (!name || (files.has(name) && files.get(name) !== item.sizeBytes))
        return yield* reject("attachment");
      files.set(name, item.sizeBytes);
    }
  });
  for (const row of rows) yield* record(yield* decodeAttachments(row.attachments));
  for (const row of answers) {
    const groups = yield* decodeAnswers(row.attachments);
    for (const items of Object.values(groups)) yield* record(items);
  }
  return files;
});

export const buildHistory = Effect.fn("HistorySnapshot.build")(function* (
  source: string,
  destination: string,
  walBytes: number | undefined,
) {
  return yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    yield* Layer.build(SqlMessageStorage.layerMigrations({})).pipe(Effect.scoped);
    yield* Layer.build(SqlRunnerStorage.layerMigrations({})).pipe(Effect.scoped);
    yield* sql`ATTACH DATABASE ${NodeURL.pathToFileURL(source).href + "?mode=ro"} AS src`;
    if (walBytes !== undefined) {
      // SQLite can ignore a broken tail and silently expose an older complete commit.
      const [page] = yield* sql<{ page_size: number }>`PRAGMA src.page_size`;
      const [frames] = yield* sql<{ log: number; busy: number }>`PRAGMA src.wal_checkpoint(NOOP)`;
      if (
        !page ||
        !frames ||
        frames.busy !== 0 ||
        frames.log < 1 ||
        walBytes !== 32 + (page.page_size + 24) * frames.log
      )
        return yield* reject("incomplete WAL");
    }
    yield* checkInput();
    yield* checkEvents();
    yield* checkPayloads();
    const attachments = yield* referencedFiles();
    const counts: Record<string, number> = {};
    const tables = yield* sql<{
      name: string;
    }>`SELECT name FROM src.sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name`;
    for (const { name } of tables) {
      const [row] = yield* sql<{ n: number }>`SELECT count(*) n FROM src.${sql(name)}`;
      counts[name] = Number(row?.n);
    }
    // Never execute source DDL, import service tables or copy secret-bearing settings.
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`CREATE TABLE history_activity AS
          SELECT 'task' AS kind, task_id AS id, thread_id, last_run_status AS status, run_count, updated_at
            FROM src.scheduled_tasks
          UNION ALL SELECT 'workflow',run_id,NULL,status,NULL,updated_at FROM src.workflow_runs
          UNION ALL SELECT 'request',runtime_request_id,thread_id,status,NULL,created_at FROM src.orchestration_v2_projection_runtime_requests`;
        yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at,deleted_at,auto_pull,default_model_selection_json)
        SELECT project_id,title,workspace_root,'[]',created_at,updated_at,deleted_at,0,default_model_selection_json FROM src.projection_projects`;
        for (const table of historyTables) {
          yield* sql`INSERT INTO main.${sql(table)} SELECT * FROM src.${sql(table)}`;
          if (
            (yield* sql`SELECT * FROM src.${sql(table)} EXCEPT SELECT * FROM main.${sql(table)} LIMIT 1`)
              .length
          )
            return yield* reject("history");
        }
        yield* rebuildMessageSearch(sql);
        // V1 rowids belong to a different table. Never synthesize V2 threads or replay old events for search.
        yield* sql`CREATE VIRTUAL TABLE history_legacy_search USING fts5(
          text, content='', tokenize='trigram remove_diacritics 1'
        )`;
        yield* sql`INSERT INTO history_legacy_search(rowid,text)
          SELECT m.rowid,m.text FROM projection_thread_messages m
          WHERE m.thread_id IN (${pendingLegacyThreads(sql)})
            AND m.role IN ('user','assistant') AND m.is_streaming=0`;
      }),
    );
    const [integrity] = yield* sql<{ integrity_check: string }>`PRAGMA main.integrity_check`;
    if (integrity?.integrity_check !== "ok" || (yield* sql`PRAGMA main.foreign_key_check`).length)
      return yield* reject("output");
    const [summary] = yield* sql<{
      instances: number;
      pendingTranscripts: number;
      activity: number;
      externalRoots: number;
    }>`
      SELECT (SELECT count(*) FROM history_activity) activity, (SELECT count(DISTINCT workspace_root) FROM projection_projects) externalRoots,(SELECT count(DISTINCT provider_instance_id) FROM orchestration_v2_projection_threads) instances,
        (SELECT count(*) FROM (${pendingLegacyThreads(sql)})) pendingTranscripts`;
    yield* sql`DETACH DATABASE src`;
    // The archive must open read-only without creating -shm or -wal files.
    yield* sql`PRAGMA journal_mode = DELETE`;
    return {
      attachments,
      summary: {
        schema: 120,
        ...summary,
        copied: Object.fromEntries(
          ["projection_projects", ...historyTables].map((name) => [name, counts[name]]),
        ),
        excluded: Object.fromEntries(
          Object.entries(counts).filter(
            ([name, n]) => n > 0 && !["projection_projects", ...historyTables].includes(name),
          ),
        ),
      },
    };
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: destination })));
});
