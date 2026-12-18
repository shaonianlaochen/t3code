import type { Claim } from "./search.ts";

// Lexical equivalence is intentionally narrower than retrieval similarity.
const aliases = new Map([
  ["骑脚踏车", "骑自行车"],
  ["骑单车", "骑自行车"],
  ["看影片", "看电影"],
  ["搭乘公共汽车", "坐公交车"],
  ["坐巴士", "坐公交车"],
  ["搭乘地铁", "坐地铁"],
]);
export const normalize = (input: string) => {
  const text = input.normalize("NFKC").trim().replace(/\s+/gu, " ");
  return aliases.get(text) ?? text;
};
export const multi = (key: string) => ["喜好", "计划", "去过", "兴趣"].includes(key);
export const canonical = (key: string, value: string) =>
  multi(key) ? key + "·" + normalize(value).toLowerCase() : key;
export const identity = (slot: string, value: string) => canonical(slot.split("·")[0]!, value);

// Only a whole, unambiguous COW lemma can share identity. Similarity is for ranking.
export function makeAliases(lexicon: Map<string, string[]>) {
  const groups = new Map<string, string[]>();
  for (const [word, senses] of lexicon) {
    if (senses.length !== 1) continue;
    const id = senses[0]!;
    const words = groups.get(id) ?? [];
    words.push(word);
    groups.set(id, words);
  }
  return (slot: string) => {
    const [field, word, tail] = slot.split("·");
    if (tail !== undefined || !word || (field !== "喜好" && field !== "兴趣")) return [slot];
    const senses = lexicon.get(word);
    if (senses?.length !== 1) return [slot];
    return groups.get(senses[0]!)!.map((w) => field + "·" + w);
  };
}
export type Aliases = ReturnType<typeof makeAliases>;

// Compute the connected component, including earlier corrections in legacy snapshots.
export function lineage(
  rows: readonly Claim[],
  seeds: Iterable<string>,
  aliases: Aliases,
  derived?: (key: string) => readonly string[],
) {
  const edges = new Map<string, Set<string>>();
  function connect(from: string, to: string) {
    const group = edges.get(from) ?? new Set<string>();
    group.add(to);
    edges.set(from, group);
  }
  for (const { slot, value } of rows) {
    const key = identity(slot, value);
    connect(slot, key);
    connect(key, slot);
  }
  const keys = new Set(seeds);
  for (const key of keys) {
    for (const dependent of derived?.(key) ?? []) keys.add(dependent);
    for (const alias of aliases(key)) keys.add(alias);
    for (const next of edges.get(key) ?? []) keys.add(next);
  }
  return keys;
}

export function spellings(slot: string, value: string, group: Aliases) {
  const terms = new Set([value]);
  for (const [variant, standard] of aliases) if (standard === value) terms.add(variant);
  for (const key of group(identity(slot, value)))
    if (key.includes("·")) terms.add(key.slice(key.indexOf("·") + 1));
  return terms;
}
