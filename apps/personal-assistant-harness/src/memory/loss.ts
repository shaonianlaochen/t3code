import type { Claim } from "./search.ts";
import {
  components,
  containsTerm,
  factKey,
  identity,
  lineage,
  spellings,
  withdrawalKeys,
  type Aliases,
} from "./identity.ts";

export interface Citation {
  subject?: string;
  claim: string;
  conversation: string | null;
  request: string;
  act?: string | null;
  quote: string;
  quote_start?: number | null;
  basis_start?: number | null;
  basis?: string | null;
  ref_tags?: string | null;
}
export interface Dependency {
  scope: string;
  claim: string;
  tag: string;
}
type Key = Pick<Claim, "kind" | "slot" | "value">;
type Tag = (key: string) => string;
export function references(c: Key, aliases: Aliases) {
  if (c.kind === "style") return [factKey(c)];
  return [
    ...withdrawalKeys(c.slot, c.value, aliases),
    factKey(c),
    c.slot,
    ...aliases(identity(c.slot, c.value)),
    ...components(c.slot, c.value, aliases),
  ];
}
export function fingerprint(e: Citation) {
  return "source:" + e.claim + ":" + e.conversation + ":" + e.request;
}

// Version links are bidirectional. Atom -> aggregate and source -> derived
// evidence are one-way. No evidence edge can erase a sibling in the same field.
export function projectLoss(
  rows: readonly Claim[],
  evidence: readonly Citation[],
  deps: readonly Dependency[],
  approvals: ReadonlyMap<string, ReadonlySet<string>>,
  stale: ReadonlySet<string>,
  rejected: ReadonlySet<string>,
  aliases: Aliases,
  tag: Tag,
  mentions: (text: string) => boolean,
) {
  const seeds = rows
    .filter((c) => references(c, aliases).some((k) => stale.has(tag(k))))
    .map(factKey);
  const keys = lineage(rows, seeds, aliases);
  const removed = new Set<string>();
  const terms = new Set<string>();
  const tainted = new Set(stale);
  for (const c of rows) {
    if (!keys.has(factKey(c))) continue;
    removed.add(c.id);
    tainted.add(tag(factKey(c)));
    for (const text of spellings(c.slot, c.value, aliases)) terms.add(text);
  }
  const byClaim = Map.groupBy(evidence, (e) => e.claim);
  const legacy = Map.groupBy(deps, (d) => d.claim);
  const partial = new Set<string>();
  const changed = new Set<string>();
  const revoked = new Set<string>();
  // A proposal can itself have supplied the context for later feedback.
  let again = true;
  while (again) {
    again = false;
    for (const c of rows) {
      if (removed.has(c.id) || (c.origin !== "feedback" && !rejected.size)) continue;
      const sources = byClaim.get(c.id) ?? [];
      const lost = sources.filter((e) => {
        if (c.origin !== "feedback") return rejected.has(tag(fingerprint(e)));
        const refs = e.ref_tags?.split(",") ?? legacy.get(c.id)?.map((d) => d.tag) ?? [];
        return (
          rejected.has(tag(fingerprint(e))) ||
          refs.some((t) => tainted.has(t)) ||
          mentions(e.quote) ||
          mentions(e.basis ?? "") ||
          containsTerm(e.quote, terms) ||
          containsTerm(e.basis ?? "", terms)
        );
      });
      if (c.origin !== "feedback" && !lost.length) continue;
      const all =
        lost.length === sources.length ||
        (c.origin === "feedback" && (mentions(c.value) || containsTerm(c.value, terms)));
      if (!lost.length && !all) continue;
      if (all) removed.add(c.id);
      for (const e of all ? sources : lost) partial.add(tag(fingerprint(e)));
      if (c.origin !== "feedback" && !all) continue;
      const support = approvals.get(c.id);
      if (
        !all &&
        support?.size &&
        [...support].every((hash) =>
          sources.some((e) => tag(fingerprint(e)) === hash && !partial.has(hash)),
        )
      )
        continue;
      revoked.add(c.id);
      const key = tag(factKey(c));
      if (!tainted.has(key)) {
        again = true;
        tainted.add(key);
      }
      changed.add(key);
    }
  }
  return { keys, removed, partial, terms, changed, revoked };
}
