// @effect-diagnostics nodeBuiltinImport:off -- AES-GCM and fsync of the containing directory are required for the independent erase ledger.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { Failure } from "../config.ts";
import type { Claim } from "./search.ts";

import { identity, lineage, spellings, type Aliases } from "./identity.ts";

const encodeTerms = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
interface Entry {
  related?: string[];
  partial?: string[];
  scope: string;
  tag: string;
  previous?: string;
  source?: number;
  action: "invalidate" | "forget" | "correct" | "rollback" | "approve";
}
interface Ledger {
  id: string;
  entries: Entry[];
}
interface Dependency {
  scope: string;
  claim: string;
  tag: string;
}
interface Snapshot {
  version: 2 | 3 | 4;
  head?: string;
  scope: string;
  vault: string;
  watermark: number;
  claims: Claim[];
  dependencies?: Dependency[];
  evidence: {
    claim: string;
    request: string;
    ref_tags?: string | null;
    conversation: string | null;
    quote: string;
    basis?: string | null;
  }[];
  revisions: { claim: string }[];
}
const invalid = () => new Failure({ status: 409, detail: "invalid_backup_or_ledger" });
const digest = (value: Buffer) => NodeCrypto.createHash("sha256").update(value).digest("hex");

function publish(path: string, data: Buffer) {
  const tmp = path + "." + NodeCrypto.randomUUID();
  NodeFS.writeFileSync(tmp, data, { mode: 0o600, flag: "wx", flush: true });
  NodeFS.renameSync(tmp, path);
  const fd = NodeFS.openSync(NodePath.dirname(path), "r");
  try {
    NodeFS.fsyncSync(fd);
  } finally {
    NodeFS.closeSync(fd);
  }
}

function openFiles(directory: string, initialize: boolean) {
  const home = NodePath.join(directory, "memory-vault");
  const keyPath = NodePath.join(home, "key");
  const journal = NodePath.join(home, "ledger");
  const fresh = initialize && !NodeFS.existsSync(home);
  if (fresh) {
    NodeFS.mkdirSync(home, { mode: 0o700 });
    publish(keyPath, NodeCrypto.randomBytes(32));
  }
  const key = NodeFS.readFileSync(keyPath);
  function encode(type: string, data: unknown) {
    const nonce = NodeCrypto.randomBytes(12);
    const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(type));
    const body = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]);
  }
  function decode<T>(type: string, data: Buffer): T {
    const cipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAAD(Buffer.from(type));
    cipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString(),
    ) as T;
  }
  if (fresh) publish(journal, encode("ledger", { id: NodeCrypto.randomUUID(), entries: [] }));
  let bytes = NodeFS.readFileSync(journal);
  const ledger = decode<Ledger>("ledger", bytes);
  let head = digest(bytes);
  const headAt = (watermark: number) =>
    watermark === ledger.entries.length ? head : ledger.entries[watermark]?.previous;
  const tag = (scope: string, slot: string) =>
    NodeCrypto.createHmac("sha256", key)
      .update(JSON.stringify([scope, slot]))
      .digest("hex");
  function verify() {
    if (!NodeFS.readFileSync(journal).equals(bytes) || !NodeFS.readFileSync(keyPath).equals(key))
      throw new Error("vault changed");
  }
  return {
    ledger,
    tag,
    head: () => head,
    headAt,
    append(entry: Entry) {
      verify();
      const next = encode("ledger", { id: ledger.id, entries: [...ledger.entries, entry] });
      publish(journal, next);
      bytes = next;
      head = digest(bytes);
      ledger.entries.push(entry);
    },
    save(data: Snapshot) {
      verify();
      const id = NodeCrypto.randomUUID();
      publish(NodePath.join(home, id + ".backup"), encode("backup:" + id, { ...data, head }));
      return { id, head, watermark: ledger.entries.length };
    },
    read(scope: string, id: string, receipt: string) {
      verify();
      if (receipt !== head || !/^[a-f0-9-]{36}$/.test(id)) throw new Error("invalid receipt");
      const data = decode<Snapshot>(
        "backup:" + id,
        NodeFS.readFileSync(NodePath.join(home, id + ".backup")),
      );
      if (
        data.scope !== scope ||
        data.vault !== ledger.id ||
        (data.version !== 2 && data.version !== 3 && data.version !== 4) ||
        (data.head !== undefined && data.head !== headAt(data.watermark)) ||
        data.watermark > ledger.entries.length
      )
        throw new Error("invalid scope");
      return data;
    },
  };
}

export const makeVault = Effect.fn("Memory.vault")(function* (
  sql: SqlClient.SqlClient,
  directory: string,
  aliases: Aliases,
) {
  const [row] = yield* sql<{
    id: string;
    applied: number;
    head: string | null;
  }>`SELECT * FROM memory_vault`;
  const vault = yield* Effect.try({ try: () => openFiles(directory, !row), catch: invalid });
  const { ledger, tag } = vault;
  if (
    row &&
    (row.id !== ledger.id ||
      row.applied > ledger.entries.length ||
      (row.head !== null && row.head !== vault.headAt(row.applied)))
  )
    return yield* invalid();
  if (!row)
    yield* sql`INSERT INTO memory_vault VALUES(${ledger.id},${ledger.entries.length},${vault.head()})`;
  const hashes = (e: Entry) => [e.tag, ...(e.related ?? [])];
  const blocked = new Set(ledger.entries.filter((e) => e.action === "forget").flatMap(hashes));
  const dependencies = (scope: string) =>
    sql<Dependency>`SELECT * FROM memory_dependencies WHERE scope=${scope}`;
  const expand = (
    scope: string,
    rows: readonly Claim[],
    seeds: Iterable<string>,
    deps: readonly Dependency[],
  ) => {
    const owners = new Map(rows.map((c) => [c.id, c.slot]));
    const derived = new Map<string, string[]>();
    for (const d of deps) {
      const owner = owners.get(d.claim);
      if (owner && d.scope === scope) {
        const targets = derived.get(d.tag) ?? [];
        targets.push(owner);
        derived.set(d.tag, targets);
      }
    }
    return lineage(rows, seeds, aliases, (key) => derived.get(tag(scope, key)) ?? []);
  };
  const affected = (
    scope: string,
    rows: readonly Claim[],
    tags: Set<string>,
    deps: readonly Dependency[],
  ) => {
    const seeds = rows
      .filter(
        (c) =>
          tags.has(tag(scope, c.slot)) ||
          aliases(identity(c.slot, c.value)).some((key) => tags.has(tag(scope, key))),
      )
      .map((c) => c.slot);
    // A dependency can outlive its source in a different snapshot.
    const owners = new Map(rows.map((c) => [c.id, c.slot]));
    for (const d of deps) {
      const owner = owners.get(d.claim);
      if (owner && d.scope === scope && tags.has(d.tag)) seeds.push(owner);
    }
    return expand(scope, rows, seeds, deps);
  };
  type Citation = Snapshot["evidence"][number];
  const fingerprint = (scope: string, e: Citation) =>
    tag(scope, "source:" + e.claim + ":" + e.conversation + ":" + e.request);
  const feedback = (
    scope: string,
  ) => sql<Citation>`SELECT e.* FROM evidence e JOIN claims c ON e.claim=c.id
     WHERE e.scope=${scope} AND c.origin='feedback'`;
  const evidenceLoss = Effect.fn("Memory.evidenceLoss")(function* (
    scope: string,
    rows: readonly Claim[],
    direct: Set<string>,
  ) {
    const deps = yield* dependencies(scope);
    const linked = expand(scope, rows, direct, deps);
    const tags = new Set([...linked].map((key) => tag(scope, key)));
    const terms = rows
      .filter((c) => direct.has(c.slot))
      .flatMap((c) => [...spellings(c.slot, c.value, aliases)]);
    const mentions = (s: string) => terms.some((term) => s.includes(term));
    const groups = Map.groupBy(yield* feedback(scope), (e) => e.claim);
    const partial: string[] = [];
    const lost = new Set(direct);
    for (const c of rows) {
      if (c.origin !== "feedback" || direct.has(c.slot)) continue;
      const sources = groups.get(c.id) ?? [];
      const unsafe = sources.filter(
        (e) =>
          mentions(e.quote) ||
          mentions(e.basis ?? "") ||
          (e.ref_tags == null
            ? linked.has(c.slot)
            : e.ref_tags.split(",").some((t) => tags.has(t))),
      );
      if (mentions(c.value) || unsafe.length === sources.length) lost.add(c.slot);
      else for (const e of unsafe) partial.push(fingerprint(scope, e));
    }
    return { keys: expand(scope, rows, lost, []), partial };
  });
  // A proposal needs two independent observations. Removing a supporting
  // observation also withdraws approval, even when another source survives.
  const prune = Effect.fn("Memory.prune")(function* (scope: string, sources: Set<string>) {
    if (!sources.size) return;
    const touched = new Set<string>();
    for (const e of yield* feedback(scope)) {
      if (!sources.has(fingerprint(scope, e))) continue;
      touched.add(e.claim);
      yield* sql`DELETE FROM evidence WHERE claim=${e.claim} AND conversation=${e.conversation} AND request=${e.request}`;
    }
    for (const id of touched) {
      const [claim] = yield* sql<Claim>`SELECT * FROM claims WHERE id=${id} AND scope=${scope}`;
      if (!claim) continue;
      yield* sql`DELETE FROM revisions WHERE claim=${id}`;
      yield* sql`DELETE FROM memory_dependencies WHERE claim=${id}`;
      const remaining = yield* sql<Citation>`SELECT * FROM evidence WHERE claim=${id}`;
      if (!remaining.length) yield* sql`DELETE FROM claims WHERE id=${id}`;
      else {
        yield* sql`UPDATE claims SET state='observed',prior=NULL WHERE id=${id} AND state IN ('approved','proposed')`;
        for (const e of remaining)
          for (const t of e.ref_tags?.split(",") ?? [])
            if (t)
              yield* sql`INSERT OR IGNORE INTO memory_dependencies VALUES(${scope},${id},${t})`;
      }
      yield* sql`UPDATE claims SET prior=NULL WHERE prior=${id} AND scope=${scope}`;
      yield* sql`UPDATE turns SET assistant_text=NULL,error='forgotten' WHERE state='completed'
        AND seq IN(SELECT seq FROM turn_links WHERE tag=${tag(scope, claim.slot)})`;
    }
  });
  const apply = Effect.fn("Memory.apply")(function* (entry: Entry, index: number) {
    const scope = entry.scope;
    if (entry.action === "forget") {
      yield* prune(scope, new Set(entry.partial));
      const removed = new Set(hashes(entry));
      const rows = yield* sql<Claim>`SELECT * FROM claims WHERE scope=${scope}`;
      const slots = affected(scope, rows, removed, yield* dependencies(scope));
      const terms = new Set<string>();
      for (const row of rows) {
        if (!slots.has(row.slot)) continue;
        for (const text of spellings(row.slot, row.value, aliases)) terms.add(text);
      }
      // Unlinked repetitions can occur in a different chat, or before the job runs.
      // Keep independently grounded fragments, never the entire mixed source turn.
      if (terms.size)
        yield* sql`UPDATE turns SET user_text='',assistant_text=NULL,error='forgotten'
        WHERE conversation_id IN (SELECT id FROM conversations WHERE persona ->> '$.id'=${scope})
        AND EXISTS(SELECT 1 FROM json_each(${yield* encodeTerms([...terms])}) AS terms
          WHERE instr(user_text,terms.value)>0 OR instr(assistant_text,terms.value)>0)`;
      for (const slot of slots) {
        removed.add(tag(scope, slot));
        yield* sql`UPDATE turns SET user_text='',assistant_text=NULL,error='forgotten'
        WHERE (conversation_id,request_id) IN (SELECT e.conversation,e.request FROM evidence e JOIN claims c ON c.id=e.claim WHERE c.scope=${scope} AND c.slot=${slot})`;
        yield* sql`DELETE FROM claims WHERE scope=${scope} AND slot=${slot}`;
      }
      for (const hash of removed) {
        blocked.add(hash);
        yield* sql`UPDATE turns SET assistant_text=NULL,error='forgotten' WHERE seq IN(SELECT seq FROM turn_links WHERE tag=${hash}) AND state='completed'`;
        yield* sql`DELETE FROM turn_links WHERE tag=${hash}`;
        yield* sql`DELETE FROM context_fences WHERE tag=${hash}`;
      }
    }
    yield* sql`UPDATE memory_vault SET applied=${index},head=${vault.headAt(index) ?? null}`;
  });
  if (row?.head === null && row.applied === ledger.entries.length)
    yield* sql`UPDATE memory_vault SET head=${vault.head()}`;
  if (row)
    for (let i = row.applied; i < ledger.entries.length; i++) {
      const entry = ledger.entries[i]!;
      if (entry.action === "invalidate" && entry.source !== undefined) {
        // The file reached disk before SQLite committed. We have no replacement
        // plaintext. Suspend the old targets and consume only this source job.
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const scope = entry.scope;
            const rows =
              yield* sql<Claim>`SELECT * FROM claims WHERE scope=${scope} AND state='active'`;
            const tags = new Set(hashes(entry));
            for (const c of rows)
              if (tags.has(tag(scope, c.slot)))
                yield* sql`UPDATE claims SET state='disputed' WHERE id=${c.id}`;
            for (const hash of tags)
              yield* sql`INSERT OR REPLACE INTO context_fences VALUES(${hash},(SELECT coalesce(max(seq),0) FROM turns))`;
            yield* sql`DELETE FROM turn_links WHERE tag=${"pending:" + entry.source}`;
            yield* sql`DELETE FROM dream_jobs WHERE scope=${scope} AND seq=${entry.source!}`;
            yield* apply(entry, i + 1);
          }),
        );
      } else if (entry.action === "forget") yield* sql.withTransaction(apply(entry, i + 1));
      else return yield* invalid();
    }
  const guard = Effect.gen(function* () {
    const [state] = yield* sql<{
      applied: number;
      head: string;
    }>`SELECT applied,head FROM memory_vault`;
    if (state?.applied !== ledger.entries.length || state.head !== vault.head())
      return yield* invalid();
  });
  const record = Effect.fn("Memory.record")(function* (
    scope: string,
    slot: string,
    action: Entry["action"],
    additional: string[] = [],
    source?: number,
  ) {
    yield* guard;

    const rows =
      action === "invalidate" && !slot.includes("·") && !additional.length
        ? []
        : yield* sql<Claim>`SELECT * FROM claims WHERE scope=${scope}`;
    const direct = expand(scope, rows, [slot, ...additional], []);
    const { keys, partial } =
      action === "forget"
        ? yield* evidenceLoss(scope, rows, direct)
        : { keys: direct, partial: [] };
    const related = new Set([...keys].map((key) => tag(scope, key)));
    const entry = {
      scope,
      tag: tag(scope, slot),
      related: [...related],
      ...(partial.length ? { partial } : {}),
      action,
      ...(source === undefined ? {} : { source }),
      previous: vault.head(),
    };
    yield* Effect.try({ try: () => vault.append(entry), catch: invalid });
    yield* apply(entry, ledger.entries.length);
    return { head: vault.head(), watermark: ledger.entries.length };
  });
  // Old releases could leave a live alias with an already erased source.
  const orphans = yield* sql<{
    scope: string;
    slot: string;
  }>`SELECT DISTINCT c.scope,c.slot FROM claims c JOIN memory_dependencies d ON d.claim=c.id WHERE d.tag='legacy-erasure'`;
  for (const orphan of orphans)
    yield* sql.withTransaction(record(orphan.scope, orphan.slot, "forget"));
  const dump = Effect.fn("Memory.export")(function* (scope: string) {
    yield* guard;
    const claims = yield* sql<Claim>`SELECT * FROM claims WHERE scope=${scope} ORDER BY rowid`;
    const evidence = yield* sql<
      Snapshot["evidence"][number]
    >`SELECT * FROM evidence WHERE scope=${scope} ORDER BY rowid`;
    const revisions = yield* sql<{
      claim: string;
    }>`SELECT * FROM revisions WHERE scope=${scope} ORDER BY rowid`;
    return {
      version: 4 as const,
      scope,
      vault: ledger.id,
      watermark: ledger.entries.length,
      claims: [...claims],
      dependencies: [...(yield* dependencies(scope))],
      evidence: [...evidence],
      revisions: [...revisions],
    };
  });
  const backup = Effect.fn("Memory.backup")(function* (scope: string) {
    const data = yield* dump(scope);
    return yield* Effect.try({ try: () => vault.save(data), catch: invalid });
  });
  const restore = Effect.fn("Memory.restore")(function* (scope: string, id: string, head: string) {
    yield* guard;
    const data = yield* Effect.try({ try: () => vault.read(scope, id, head), catch: invalid });
    const existing =
      yield* sql`SELECT id FROM claims WHERE scope=${scope} UNION ALL SELECT seq FROM dream_jobs WHERE scope=${scope} LIMIT 1`;
    if (existing.length)
      return yield* new Failure({ status: 409, detail: "restore_requires_empty_memory" });
    const stale = new Set([...blocked, ...ledger.entries.slice(data.watermark).flatMap(hashes)]);
    const partial = new Set(
      ledger.entries.filter((e) => e.scope === scope).flatMap((e) => e.partial ?? []),
    );
    const touched = new Set(
      data.evidence.filter((e) => partial.has(fingerprint(scope, e))).map((e) => e.claim),
    );
    const deps = (data.dependencies ?? []).filter(
      (d) => !touched.has(d.claim) || !blocked.has(d.tag),
    );
    for (const slot of affected(scope, data.claims, stale, deps)) stale.add(tag(scope, slot));
    const legacyErasure =
      data.version === 2 && ledger.entries.some((e) => e.scope === scope && e.action === "forget");
    // A v2 backup taken after a legacy erase may have lost the only edge to an orphan.
    if (
      legacyErasure &&
      data.claims.some((c) => c.origin === "user") &&
      ledger.entries
        .slice(0, data.watermark)
        .some((e) => e.scope === scope && e.action === "forget" && !e.related)
    )
      return yield* invalid();
    const claims = data.claims.filter(
      (c) => !stale.has(tag(scope, c.slot)) && !(legacyErasure && c.origin === "feedback"),
    );
    // Older writers did not journal spoken retractions or replacements.
    if (data.version < 4)
      for (const c of claims) if (c.origin === "user" && c.state === "active") c.state = "disputed";
    const ids = new Set(claims.map((c) => c.id));
    for (const c of claims) yield* sql`INSERT INTO claims ${sql.insert({ ...c })}`;
    for (const e of data.evidence) {
      if (!ids.has(e.claim)) continue;
      if (data.version < 4 && e.conversation !== null) {
        e.quote = "";
        e.basis = null;
      }
      yield* sql`INSERT INTO evidence ${sql.insert(e)}`;
    }
    for (const r of data.revisions)
      if (ids.has(r.claim)) yield* sql`INSERT INTO revisions ${sql.insert(r)}`;
    for (const d of deps)
      if (ids.has(d.claim)) yield* sql`INSERT INTO memory_dependencies ${sql.insert({ ...d })}`;
    if (legacyErasure) {
      const missing = [...affected(scope, data.claims, blocked, deps)].filter(
        (key) => !blocked.has(tag(scope, key)),
      );
      if (missing.length) yield* record(scope, missing[0]!, "forget", missing.slice(1));
    }
    if (touched.size) {
      yield* prune(scope, partial);
      return yield* sql<Claim>`SELECT * FROM claims WHERE scope=${scope}`;
    }
    return claims;
  });
  return { record, tag, blocked, dump, backup, restore, guard, head: () => vault.head() };
});
