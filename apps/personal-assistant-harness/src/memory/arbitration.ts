// Candidate and holder checks adapted from PersonalClaw memory_formation.adjudicate
// (eec2e9e, MIT). Unknown targets cannot fall back to ADD in a private memory.
import type { Candidate } from "./dream.ts";
import { components, identity, lineage, multi, normalize, type Aliases } from "./identity.ts";
import type { Claim } from "./search.ts";

export function adjudicate(
  versions: readonly Claim[],
  x: Candidate,
  aliases: Aliases,
  manual: boolean,
  prior?: string,
) {
  const rows = versions.filter((c) => c.state !== "retired" && c.state !== "rolled_back");
  const many = multi(x.slot.split("·")[0]!);
  const matching = (value: string) => {
    const keys = aliases(identity(x.slot, value));
    return rows.filter((c) =>
      many ? keys.includes(identity(c.slot, c.value)) : normalize(c.value) === normalize(value),
    );
  };
  if (x.ambiguousObject) {
    const active = rows.filter((c) => c.state === "active");
    if (
      !x.denial ||
      !active.some((c) => c.value === x.value) ||
      active.some((c) => c.value === x.value + "了")
    )
      return "ambiguous_object";
  }
  const matches = matching(x.value);
  const aggregates = (value: string) => {
    if (!many) return [];
    const keys = new Set(aliases(identity(x.slot, value)));
    return rows.filter(
      (c) => c.state === "active" && components(c.slot, c.value, aliases).some((k) => keys.has(k)),
    );
  };
  // Retractions suspend every assertion of this atom, including inseparable
  // aggregates from older writers. They never manufacture a new version.
  if (x.denial) {
    const affected = [...matches.filter((c) => c.state === "active"), ...aggregates(x.value)];
    if (!affected.length) return "unknown_target";
    if (affected.some((c) => c.origin === "confirmed")) return "confirmed_target";
    return { action: "withdraw" as const, slot: x.slot, same: affected[0]!, affected };
  }
  const targets = prior
    ? rows.filter((c) => c.id === prior)
    : x.previous
      ? matching(x.previous).filter((c) => c.state === "active")
      : matches;
  const historical =
    x.previous && x.temporal && x.replaces && !x.review && !versions.length
      ? x.previous
      : undefined;
  if ((prior || x.previous) && !targets.length && !historical) return "unknown_target";
  if (!manual && x.replaces && !many && rows.length && !rows.some((c) => c.state === "active"))
    return "disputed_target";
  if (targets.length > 1) return "ambiguous_target";
  const target = targets[0];
  // Old spellings reserve an identity even after its displayed value changes.
  // An obsolete spelling can block a new assertion, never select a live correction target.
  if (!manual && many && !matches.length) {
    const keys = lineage(versions, [identity(x.slot, x.value)], aliases, false);
    const owners = rows.filter((c) => keys.has(c.slot));
    if (owners.some((c) => c.slot !== target?.slot)) return "superseded_target";
  }
  const slot = target?.slot ?? x.slot;
  const existing = rows.filter((c) => c.slot === slot);
  const reflective = x.kind === "style" || x.kind === "interest";
  if (!manual && (matches.some((c) => c.slot !== slot) || (x.previous && matches.length)))
    return "ambiguous_target";
  const same = manual ? undefined : matches[0];
  if (!manual && !same && existing.some((c) => c.origin === "confirmed")) return "confirmed_target";
  const action: "support" | "observe" | "replace" | "dispute" | "add" = same
    ? "support"
    : reflective
      ? "observe"
      : manual || (x.replaces && !x.review)
        ? "replace"
        : x.review || existing.length
          ? "dispute"
          : "add";
  const affected =
    action === "replace"
      ? [...existing, ...matches.filter((c) => c.slot !== slot)]
      : action === "dispute"
        ? existing.filter((c) => c.state === "active")
        : [];
  if (target && affected.includes(target)) {
    for (const c of aggregates(target.value)) {
      if (!manual && c.origin === "confirmed") return "confirmed_target";
      if (!affected.includes(c)) affected.push(c);
    }
  }
  return {
    action,
    slot,
    same,
    affected,
    historical,
    prior: target?.id ?? existing.find((c) => c.state === "active")?.id ?? null,
  } as const;
}
