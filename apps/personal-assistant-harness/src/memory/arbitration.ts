// Candidate and holder checks adapted from PersonalClaw memory_formation.adjudicate
// (eec2e9e, MIT). Unknown targets cannot fall back to ADD in a private memory.
import type { Candidate } from "./dream.ts";
import { identity, multi, normalize, type Aliases } from "./identity.ts";
import type { Claim } from "./search.ts";

export function adjudicate(
  rows: readonly Claim[],
  x: Candidate,
  aliases: Aliases,
  manual: boolean,
  prior?: string,
) {
  const many = multi(x.slot.split("·")[0]!);
  const matching = (value: string) => {
    const keys = aliases(identity(x.slot, value));
    return rows.filter((c) =>
      many ? keys.includes(identity(c.slot, c.value)) : normalize(c.value) === normalize(value),
    );
  };
  const matches = matching(x.value);
  const targets = prior
    ? rows.filter((c) => c.id === prior)
    : x.previous
      ? matching(x.previous)
      : matches;
  if ((prior || x.previous || x.denial) && !targets.length) return "unknown_target";
  if (targets.length > 1) return "ambiguous_target";
  const target = targets[0];
  const slot = target?.slot ?? x.slot;
  const existing = rows.filter((c) => c.slot === slot);
  const reflective = x.kind === "style" || x.kind === "interest";
  if (!manual && (matches.some((c) => c.slot !== slot) || (x.previous && matches.length)))
    return "ambiguous_target";
  const same = manual ? undefined : matches[0];
  if (!manual && (!same || x.denial) && existing.some((c) => c.origin === "confirmed"))
    return "confirmed_target";
  const action = x.denial
    ? "withdraw"
    : same
      ? "support"
      : reflective
        ? "observe"
        : manual || (x.replaces && !x.review)
          ? "replace"
          : x.review || existing.length
            ? "dispute"
            : "add";
  const affected =
    action === "withdraw"
      ? same?.state === "active"
        ? [same]
        : []
      : action === "replace"
        ? [...existing, ...matches.filter((c) => c.slot !== slot)]
        : action === "dispute"
          ? existing.filter((c) => c.state === "active")
          : [];
  return { action, slot, same, affected, prior: target?.id ?? existing[0]?.id ?? null };
}
