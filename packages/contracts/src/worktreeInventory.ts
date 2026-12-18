import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

export const WorktreeInventoryInput = Schema.Struct({
  projectId: ProjectId,
  repository: Schema.optionalKey(Schema.String),
  measure: Schema.optionalKey(
    Schema.Struct({ path: Schema.String, head: Schema.String, common: Schema.Boolean }),
  ),
});
export type WorktreeInventoryInput = typeof WorktreeInventoryInput.Type;

export const WorktreeSpace = Schema.Struct({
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
