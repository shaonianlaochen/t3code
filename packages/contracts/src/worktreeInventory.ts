import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

export const WorktreeInventoryInput = Schema.Struct({
  projectId: ProjectId,
  repository: Schema.optionalKey(Schema.String),
  measure: Schema.optionalKey(
    Schema.Struct({
      path: Schema.String,
      head: Schema.String,
      common: Schema.Boolean,
      preview: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});
export type WorktreeInventoryInput = typeof WorktreeInventoryInput.Type;

const bytes = Schema.NullOr(Schema.Number);
export const StoragePreview = Schema.Struct({
  groups: Schema.Struct({
    source: bytes,
    dependencies: bytes,
    build: bytes,
    cache: bytes,
    archives: bytes,
    linked: bytes,
    other: bytes,
  }),
  lastActivity: Schema.NullOr(Schema.String),
  settledAt: Schema.NullOr(Schema.String),
  pinned: Schema.Boolean,
  explicit: Schema.Boolean,
  taskFolder: Schema.Boolean,
  idle: Schema.NullOr(Schema.Boolean),
  changed: Schema.Boolean,
  localChanges: Schema.NullOr(Schema.Boolean),
  ignored: Schema.NullOr(Schema.Boolean),
  baseline: Schema.NullOr(Schema.String),
  baselineHead: Schema.NullOr(Schema.String),
  included: Schema.NullOr(Schema.Boolean),
});
export type StoragePreview = typeof StoragePreview.Type;

export const WorktreeSpace = Schema.Struct({
  preview: Schema.optionalKey(StoragePreview),
  logical: Schema.NullOr(Schema.Number),
  allocated: Schema.NullOr(Schema.Number),
  shared: Schema.NullOr(Schema.Number),
  cache: Schema.NullOr(Schema.Number),
  incomplete: Schema.NullOr(
    Schema.Literals(["timeout", "limit", "inaccessible", "nested", "volume", "changed"]),
  ),
});
export type WorktreeSpace = typeof WorktreeSpace.Type;

export const WorktreeInventory = Schema.Struct({
  measuredAt: Schema.String,
  volume: Schema.NullOr(
    Schema.Struct({
      capacity: Schema.Number,
      available: Schema.Number,
      freeFiles: Schema.NullOr(Schema.Number),
    }),
  ),
  trees: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      head: Schema.String,
      branch: Schema.NullOr(Schema.String),
      main: Schema.Boolean,
      locked: Schema.Boolean,
      prunable: Schema.Boolean,
      accessible: Schema.Boolean,
      protected: Schema.Boolean,
      terminal: Schema.NullOr(Schema.Boolean),
      threads: Schema.Array(
        Schema.Struct({
          id: ThreadId,
          title: Schema.String,
          active: Schema.Boolean,
          archived: Schema.Boolean,
          scheduled: Schema.Boolean,
        }),
      ),
    }),
  ),
  truncated: Schema.Boolean,
  space: Schema.NullOr(WorktreeSpace),
});
export type WorktreeInventory = typeof WorktreeInventory.Type;
