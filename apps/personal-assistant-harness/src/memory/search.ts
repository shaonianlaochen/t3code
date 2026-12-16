import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as SqlClient from "effect/sql/SqlClient";
import { cosineSimilarity } from "./cosine.ts";

export interface Claim {
  id: string;
  scope: string;
  kind: string;
  slot: string;
  value: string;
  origin: string;
  state: string;
  prior: string | null;
  created: string;
  ended: string | null;
}
export type Mode = "keyword" | "time" | "hybrid";
const stop = new Set([
  "什么",
  "我的",
  "记得",
  "现在",
  "以前",
  "最近",
  "那个",
  "喜欢",
  "怎么",
  "还是",
  "哪里",
  "今天",
  "时候",
  "已经",
  "需要",
  "一下",
  "我们",
  "是否",
]);
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const alphabet = /[\p{Script=Han}]+|[\p{L}\p{N}]+/gu;

let loaded: Map<string, string[]> | undefined;
export const loadLexicon = Effect.gen(function* () {
  if (loaded) return loaded;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(
    import.meta.dirname,
    import.meta.filename.endsWith(".ts") ? "" : "memory",
    "cow.txt",
  );
  const dictionary = new Map<string, string[]>();
  const data = yield* fs.readFileString(file);
  for (const [i, line] of data.trim().split("\n").entries()) {
    for (const word of line.split(" ")) {
      const ids = dictionary.get(word) ?? [];
      ids.push("s" + i);
      dictionary.set(word, ids);
    }
  }
  loaded = dictionary;
  return dictionary;
});

export function features(text: string, lexicon: Map<string, string[]>) {
  const normalized = text.normalize("NFKC").toLowerCase();
  const words = new Set<string>(),
    concepts = new Set<string>();
  for (const { segment, isWordLike } of segmenter.segment(normalized)) {
    if (isWordLike && (segment.length > 1 || normalized.trim().length === 1) && !stop.has(segment))
      words.add(segment);
  }
  for (const part of normalized.match(alphabet) ?? []) {
    if (!/^\p{Script=Han}/u.test(part)) {
      words.add(part);
      continue;
    }
    if (part.length === 1) words.add(part);
    for (let i = 0; i < part.length - 1; i++) {
      const pair = part.slice(i, i + 2);
      if (!stop.has(pair)) words.add(pair);
      for (let n = 2; n <= 10 && i + n <= part.length; n++) {
        for (const id of lexicon.get(part.slice(i, i + n)) ?? []) concepts.add(id);
      }
    }
  }
  return { words: [...words], concepts: [...concepts] };
}

interface Candidate extends Claim {
  concepts: string;
  days: number;
}
function similarity(left: string[], right: string) {
  const a = new Set(left),
    b = new Set(right.split(" "));
  const keys = [...new Set([...a, ...b])];
  return cosineSimilarity(
    keys.map((x) => Number(a.has(x))),
    keys.map((x) => Number(b.has(x))),
  );
}
export function makeIndex(sql: SqlClient.SqlClient, lexicon: Map<string, string[]>) {
  const add = Effect.fn("Recall.add")(function* (id: string) {
    const [row] = yield* sql<
      Claim & { rowid: number }
    >`SELECT rowid,* FROM claims WHERE id=${id} AND state='active'`;
    if (!row) return;
    const { words, concepts } = features(row.slot.split("·")[0] + " " + row.value, lexicon);
    yield* sql`INSERT OR REPLACE INTO recall(rowid,words,concepts) VALUES(${row.rowid},${words.join(" ")},${concepts.join(" ")})`;
  });
  const search = Effect.fn("Recall.search")(function* (
    scope: string,
    q: string,
    mode: Mode = "hybrid",
  ) {
    const { words, concepts } = features(q.slice(0, 512), lexicon);
    const match = (field: string, keys: string[]) => {
      const expression =
        field +
        " : (" +
        keys
          .slice(0, 48)
          .map((w) => '"' + w.replaceAll('"', '""') + '"')
          .join(" OR ") +
        ")";
      const order =
        mode === "keyword"
          ? sql`rank`
          : sql`bm25(recall) * (1+0.5/(1+max(0,days)/60)),c.created DESC`;
      return sql<Candidate>`SELECT c.*,recall.concepts,julianday('now')-julianday(c.created) days FROM recall
   JOIN claims c ON c.rowid=recall.rowid WHERE recall MATCH ${expression}
   AND c.scope=${scope} AND c.state='active' ORDER BY ${order},c.rowid DESC LIMIT 64`;
    };
    const literal = words.length ? yield* match("words", words) : [];
    const semantic = mode === "hybrid" && concepts.length ? yield* match("concepts", concepts) : [];
    const ranks = new Map<string, { claim: Claim; score: number }>();
    function merge(rows: readonly Candidate[], weight: number) {
      for (const [rank, { days, concepts: _, ...claim }] of rows.entries()) {
        const boost =
          mode === "keyword"
            ? 0
            : 0.001 / (1 + Math.max(0, days) / 30) +
              (claim.origin === "confirmed" ? 0.0006 : 0) +
              (claim.kind === "goal" ? 0.0004 : 0);
        const exact = claim.value.includes(q) || claim.slot.split("·")[0] === q;
        const score =
          (ranks.get(claim.id)?.score ?? boost + (exact ? 0.05 : 0)) + weight / (20 + rank);
        ranks.set(claim.id, { claim, score });
      }
    }
    merge(literal, 1);
    // A generic synonym can match many rows. Preserve the best lexical hit.
    const strongest = [...ranks.values()].sort((a, b) => b.score - a.score)[0];
    if (strongest) strongest.score += 0.05;
    merge(
      semantic
        .map((row) => ({ row, score: similarity(concepts, row.concepts) }))
        .sort((a, b) => b.score - a.score)
        .map((x) => x.row),
      0.94,
    );
    return [...ranks.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((x) => x.claim);
  });
  return { add, search };
}
