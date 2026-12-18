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
  includeAggregates = true,
) {
  const edges = new Map<string, Set<string>>();
  function connect(from: string, to: string) {
    const group = edges.get(from) ?? new Set<string>();
    group.add(to);
    edges.set(from, group);
  }
  for (const row of rows) {
    const slot = factKey(row);
    const key = row.kind === "style" ? slot : identity(slot, row.value);
    if (includeAggregates)
      for (const atom of components(slot, row.value, aliases)) connect(atom, slot);
    connect(slot, key);
    connect(key, slot);
  }
  const keys = new Set(seeds);
  for (const key of keys) {
    for (const alias of aliases(key)) keys.add(alias);
    for (const next of edges.get(key) ?? []) keys.add(next);
  }
  return keys;
}

// A withdrawal has a narrower identity than a single-valued field. A
// withdrawal of one value must not fence an unrelated current value.
export function withdrawalKeys(slot: string, value: string, group: Aliases) {
  const field = slot.split("·")[0]!;
  const keys = multi(field)
    ? [...group(identity(slot, value)), ...components(slot, value, group)]
    : [field.length + ":" + field + normalize(value)];
  return keys.map((key) => "withdraw:" + key);
}

export function spellings(slot: string, value: string, group: Aliases) {
  const terms = new Set([value]);
  for (const [variant, standard] of aliases) if (standard === value) terms.add(variant);
  for (const key of group(identity(slot, value)))
    if (key.includes("·")) terms.add(key.slice(key.indexOf("·") + 1));
  return terms;
}

// A feedback field controls activation. Its independently evidenced values have
// distinct identities, even though only one style can be approved at a time.
export function factKey(c: Pick<Claim, "kind" | "slot" | "value">) {
  return c.kind === "style" ? "表达方式·" + normalize(c.value).toLowerCase() : c.slot;
}

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const conjunctions = new Set([
  "和",
  "与",
  "及",
  "以及",
  "还有",
  "、",
  "并",
  "并且",
  "跟",
  "&",
  "＋",
  "+",
]);

// Segment before interpreting coordination. A connective embedded in a word
// is part of that word. Offsets refer to the unnormalized source string.
export function parts(value: string) {
  const spans: { text: string; start: number }[] = [];
  let start = 0;
  for (const token of segmenter.segment(value)) {
    if (!conjunctions.has(token.segment)) continue;
    spans.push({ text: value.slice(start, token.index), start });
    start = token.index + token.segment.length;
  }
  spans.push({ text: value.slice(start), start });
  return spans;
}

// An aggregate depends on each atom. The reverse is deliberately not true.
export function components(slot: string, value: string, aliases: Aliases) {
  const field = slot.split("·")[0]!;
  if (!multi(field)) return [];
  const spans = parts(value);
  return spans.length > 1 ? spans.flatMap((p) => aliases(canonical(field, p.text))) : [];
}

export function containsTerm(text: string, terms: ReadonlySet<string>) {
  if (!text || !terms.size) return false;
  const words = Array.from(segmenter.segment(text), (t) => t.index);
  const ends = new Set([...words, text.length]);
  for (const start of words)
    for (const term of terms) {
      if (ends.has(start + term.length) && text.startsWith(term, start)) return true;
    }
  return false;
}

export function matchesDigest(
  text: string,
  lengths: ReadonlySet<number>,
  match: (word: string) => boolean,
) {
  if (!text || lengths.size === 0) return false;
  const input = text.normalize("NFKC").toLowerCase();
  const starts = Array.from(segmenter.segment(input), (t) => t.index);
  const ends = new Set([...starts, input.length]);
  for (const i of starts)
    for (const len of lengths) {
      if (ends.has(i + len) && match(input.slice(i, i + len))) return true;
    }
  return false;
}
