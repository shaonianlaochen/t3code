import type * as SqlClient from "effect/sql/SqlClient";

export const pendingLegacyThreads = (sql: SqlClient.SqlClient) => sql`
  SELECT thread.thread_id
  FROM projection_threads AS thread
  WHERE NOT EXISTS (
    SELECT 1
    FROM orchestration_events AS event INDEXED BY orchestration_events_v2_created_threads_idx
    WHERE event.application_event_version = 2
      AND event.aggregate_kind = 'thread'
      AND event.stream_id = thread.thread_id
      AND event.event_type = 'thread.created'
  )
  UNION
  SELECT legacy_import.thread_id
  FROM orchestration_v2_legacy_imports AS legacy_import
  WHERE legacy_import.transcript_imported_at IS NULL
`;
