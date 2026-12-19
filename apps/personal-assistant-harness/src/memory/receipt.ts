import * as Schema from "effect/Schema";

const action = Schema.Literals([
  "add",
  "replace",
  "withdraw",
  "support",
  "review",
  "dispute",
  "feedback",
  "withdrawal_fence",
  "superseded_source",
  "unknown_target",
  "confirmed_target",
  "disputed_target",
  "ambiguous_target",
  "superseded_target",
  "unverified_withdrawal",
  "ambiguous_evidence",
  "ambiguous_object",
  "protected_field",
  "invalid_analysis",
  "analysis_failed",
  "commit_failed",
  "filtered",
  "ignore",
  "disabled",
  "unmetered",
  "chat_failed",
  "analysis_not_authorized",
  "limit_reached",
]);
export type Action = typeof action.Type;
const schema = Schema.Struct({
  version: Schema.Literal(1),
  analysis: Schema.Literals(["pending", "running", "completed", "skipped", "failed", "unknown"]),
  status: Schema.Literals([
    "pending",
    "applied",
    "partial",
    "needs_confirmation",
    "no_change",
    "skipped",
    "failed",
    "unknown",
  ]),
  actions: Schema.Array(action),
});
type Receipt = typeof schema.Type;
const json = Schema.fromJsonString(schema);
const encode = Schema.encodeSync(json);
const decode = Schema.decodeUnknownOption(json);

export function receipt(
  analysis: Receipt["analysis"],
  status: Receipt["status"],
  ...actions: Action[]
) {
  return encode({ version: 1, analysis, status, actions });
}

export function readReceipt(raw: string | null): Receipt {
  const parsed = decode(raw);
  return parsed._tag === "Some"
    ? parsed.value
    : { version: 1, analysis: "unknown", status: "unknown", actions: [] };
}

export function completed(actions: Action[]) {
  const applied = actions.filter((a) => a === "add" || a === "replace" || a === "withdraw").length;
  if (applied)
    return receipt("completed", applied === actions.length ? "applied" : "partial", ...actions);
  if (
    actions.some(
      (a) => a === "invalid_analysis" || a === "ambiguous_evidence" || a === "protected_field",
    )
  )
    return receipt("completed", "failed", ...actions);
  if (
    actions.some(
      (a) =>
        a === "dispute" ||
        a === "review" ||
        a === "unverified_withdrawal" ||
        a === "ambiguous_object" ||
        (a.endsWith("_target") && a !== "superseded_target"),
    )
  )
    return receipt("completed", "needs_confirmation", ...actions);
  return receipt("completed", "no_change", ...actions);
}
