import * as Schema from "effect/Schema";
import { ProjectId } from "./baseSchemas.ts";

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const oid = Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/));
export const GraphDiffKind = Schema.Literals([
  "commit",
  "range",
  "staged",
  "unstaged",
  "untracked",
]);
export type GraphDiffKind = typeof GraphDiffKind.Type;

export const GitGraphInput = Schema.Struct({
  projectId: ProjectId,
  checkout: Schema.optionalKey(Schema.String),
  repository: Schema.optionalKey(Schema.String),
  focus: Schema.optionalKey(Schema.String),
  baseline: Schema.optionalKey(Schema.String),
  offset: Schema.optionalKey(count),
  refOffset: Schema.optionalKey(count),
  snapshot: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(
    Schema.Struct({
      hash: oid,
      parent: count,
      kind: GraphDiffKind,
    }),
  ),
});
export type GitGraphInput = typeof GitGraphInput.Type;

export const GraphCommit = Schema.Struct({
  hash: oid,
  parents: Schema.Array(oid),
  subject: Schema.String,
  shortened: Schema.Boolean,
  time: Schema.Number,
});
export type GraphCommit = typeof GraphCommit.Type;

export const GitGraphPage = Schema.Struct({
  snapshot: Schema.String,
  measuredAt: Schema.String,
  head: Schema.NullOr(oid),
  branch: Schema.NullOr(Schema.String),
  remoteMain: Schema.NullOr(Schema.String),
  shallow: Schema.Boolean,
  refs: Schema.Array(Schema.Struct({ name: Schema.String, hash: oid })),
  commits: Schema.Array(GraphCommit),
  next: Schema.NullOr(count),
  nextRef: Schema.NullOr(count),
  detail: Schema.NullOr(
    Schema.Struct({
      ahead: Schema.NullOr(count),
      behind: Schema.NullOr(count),
      base: Schema.NullOr(oid),
      patch: Schema.NullOr(Schema.String),
      truncated: Schema.Boolean,
    }),
  ),
});
export type GitGraphPage = typeof GitGraphPage.Type;
