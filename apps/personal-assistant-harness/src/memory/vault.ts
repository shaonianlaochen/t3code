// @effect-diagnostics nodeBuiltinImport:off -- AES-GCM and fsync of the containing directory are required for the independent erase ledger.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { Failure } from "../config.ts";
import type { Claim } from "./search.ts";

import {
  projectIsolation,
  projectLoss,
  fingerprint,
  references,
  type Dependency,
  type Citation,
} from "./loss.ts";
import { subject } from "./provenance.ts";
import { factKey, containsTerm, matchesDigest, lineage, type Aliases } from "./identity.ts";

const encodeTerms = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
interface Entry {
  related?: string[];
  partial?: string[];
  terms?: [number, string][];
  scope: string;
  tag: string;
  previous?: string;
  source?: number;
  message?: string;
  withdrawals?: string[];
  action: "invalidate" | "forget" | "correct" | "rollback" | "approve";
}
interface Ledger {
  id: string;
  entries: Entry[];
}
interface Snapshot {
  version: 2 | 3 | 4 | 5;
  head?: string;
  scope: string;
  vault: string;
  watermark: number;
  claims: Claim[];
  dependencies?: Dependency[];
  evidence: Citation[];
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
        (data.version !== 2 && data.version !== 3 && data.version !== 4 && data.version !== 5) ||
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
  const citations = (scope: string) =>
    sql<Citation>`SELECT * FROM evidence WHERE scope=${scope} ORDER BY rowid`;
  const terms = new Map<string, Set<number>>();
  const markers = new Set<string>();
  function rememberTerms(entry: Entry) {
    const lengths = terms.get(entry.scope) ?? new Set<number>();
    for (const [size, hash] of entry.terms ?? []) {
      lengths.add(size);
      markers.add(hash);
    }
    terms.set(entry.scope, lengths);
  }
  for (const e of ledger.entries) rememberTerms(e);
  function mentions(scope: string, text: string) {
    const lengths = terms.get(scope);
    return (
      !!lengths && matchesDigest(text, lengths, (w) => markers.has(tag(scope, "mention:" + w)))
    );
  }
  const forgotten = (
    scope: string,
    c: Pick<Claim, "slot" | "kind" | "value">,
    quote: string,
    basis?: string,
  ) =>
    references(c, aliases).some((k) => blocked.has(tag(scope, k))) ||
    ((c.kind === "style" || c.kind === "interest") &&
      [c.value, quote, basis ?? ""].some((t) => mentions(scope, t)));

  const graph = Effect.fn("Memory.evidenceGraph")(function* (scope: string) {
    const rows = yield* sql<Claim>`SELECT * FROM claims WHERE scope=${scope}`;
    const evidence = yield* citations(scope);
    const bound = yield* sql<{
      claim: string;
      hash: string;
    }>`SELECT r.claim,j.value AS hash FROM revisions r,json_each(r.support) j WHERE r.scope=${scope} AND r.action='approved'`;
    const approvals = new Map(
      [...Map.groupBy(bound, (b) => b.claim)].map(
        ([id, list]) => [id, new Set(list.map((b) => b.hash))] as const,
      ),
    );
    return { rows, evidence, approvals, deps: yield* dependencies(scope) };
  });
  const plan = Effect.fn("Memory.plan")(function* (
    scope: string,
    stale: Set<string>,
    partial: Set<string>,
  ) {
    const { rows, evidence, approvals, deps } = yield* graph(scope);
    const loss = projectLoss(
      rows,
      evidence,
      deps,
      approvals,
      stale,
      partial,
      aliases,
      (k) => tag(scope, k),
      (text) => mentions(scope, text),
    );
    return { ...loss, rows, evidence };
  });
  // Apply one projection inside the writer transaction, including when
  // importing a logical snapshot. No filtered row reaches the recall index.
  const reconcile = Effect.fn("Memory.reconcile")(function* (
    scope: string,
    stale: Set<string>,
    partial: Set<string>,
    live: boolean,
  ) {
    const loss = yield* plan(scope, stale, partial);
    const touched = new Set<string>();
    for (const e of loss.evidence) {
      const drop = loss.removed.has(e.claim);
      if (!drop && !loss.partial.has(tag(scope, fingerprint(e)))) continue;
      if (live && e.conversation)
        yield* sql`UPDATE turns SET user_text='',assistant_text=NULL,error='forgotten'
         WHERE conversation_id=${e.conversation} AND request_id=${e.request}`;
      if (drop) continue;
      yield* sql`DELETE FROM evidence WHERE claim=${e.claim} AND conversation=${e.conversation} AND request=${e.request}`;
      touched.add(e.claim);
    }
    for (const id of loss.removed) {
      yield* sql`UPDATE claims SET prior=NULL WHERE scope=${scope} AND prior=${id}`;
      yield* sql`DELETE FROM claims WHERE scope=${scope} AND id=${id}`;
    }
    for (const id of touched) {
      if (loss.revoked.has(id)) {
        yield* sql`DELETE FROM revisions WHERE claim=${id}`;

        yield* sql`UPDATE claims SET state='observed',prior=NULL WHERE id=${id} AND state IN ('approved','proposed')`;
        yield* sql`UPDATE claims SET prior=NULL WHERE prior=${id} AND scope=${scope}`;
      }
      yield* sql`DELETE FROM memory_dependencies WHERE claim=${id}`;
      const remaining = yield* sql<Citation>`SELECT * FROM evidence WHERE claim=${id}`;
      for (const e of remaining)
        for (const t of e.ref_tags?.split(",") ?? [])
          if (t) yield* sql`INSERT OR IGNORE INTO memory_dependencies VALUES(${scope},${id},${t})`;
    }
    if (live) {
      if (loss.terms.size) {
        const values = yield* encodeTerms([...loss.terms]);
        const turns = yield* sql<{
          seq: number;
          user_text: string;
          assistant_text: string | null;
        }>`SELECT seq,user_text,assistant_text FROM turns
          WHERE conversation_id IN (SELECT id FROM conversations WHERE persona ->> '$.id'=${scope})
          AND EXISTS(SELECT 1 FROM json_each(${values}) AS terms
            WHERE instr(user_text,terms.value)>0 OR instr(assistant_text,terms.value)>0)`;
        for (const t of turns) {
          const user = containsTerm(t.user_text, loss.terms);
          if (user || containsTerm(t.assistant_text ?? "", loss.terms))
            yield* sql`UPDATE turns SET user_text=CASE WHEN ${user ? 1 : 0} THEN '' ELSE user_text END,
              assistant_text=NULL,error='forgotten' WHERE seq=${t.seq}`;
        }
      }
      const links = new Set([
        ...stale,
        ...loss.changed,
        ...[...loss.keys].map((k) => tag(scope, k)),
      ]);
      for (const hash of links) {
        yield* sql`UPDATE turns SET assistant_text=NULL,error='forgotten' WHERE seq IN(SELECT seq FROM turn_links WHERE tag=${hash}) AND state='completed'`;
        yield* sql`DELETE FROM turn_links WHERE tag=${hash}`;
        yield* sql`DELETE FROM context_fences WHERE tag=${hash}`;
      }
    }
    return loss;
  });
  const isolate = Effect.fn("Memory.isolate")(function* (scope: string) {
    yield* sql`UPDATE claims SET state=CASE WHEN state='retired' THEN state ELSE 'disputed' END,isolation='missing_source'
      WHERE scope=${scope} AND state IN ('active','proposed','approved','observed','retired')
      AND isolation IS NULL AND NOT EXISTS
      (SELECT 1 FROM evidence WHERE claim=claims.id AND request<>'')`;
    const [needed] = yield* sql`SELECT 1 FROM claims WHERE scope=${scope}
      AND (isolation IS NOT NULL OR origin='feedback') LIMIT 1`;
    if (!needed) return;
    const { rows, evidence, approvals, deps } = yield* graph(scope);
    const { isolated, tags, unknown } = projectIsolation(rows, evidence, deps, approvals, (k) =>
      tag(scope, k),
    );
    const direct = new Set(deps.filter((d) => d.tag === unknown).map((d) => d.claim));
    for (const id of isolated) {
      const reason = direct.has(id) ? "ambiguous_legacy_style" : "isolated_dependency";
      yield* sql`UPDATE claims SET isolation=coalesce(isolation,${reason}),
        state=CASE WHEN state IN ('rolled_back','retired') THEN state ELSE 'disputed' END
        WHERE scope=${scope} AND id=${id} AND (isolation IS NULL OR state IN ('active','proposed','approved','observed'))`;
    }
    // Block historical replies and their pending reflection without deleting
    // the transcript, the revision, or the evidence used to justify it.
    for (const hash of tags) {
      yield* sql`INSERT INTO context_fences SELECT tag,max(seq) FROM turn_links WHERE tag=${hash} GROUP BY tag
        ON CONFLICT(tag) DO UPDATE SET through_seq=max(through_seq,excluded.through_seq)`;
      yield* sql`INSERT OR IGNORE INTO reflection_denials
        SELECT j.seq,j.scope,'isolated_dependency' FROM dream_jobs j JOIN turn_links l USING(seq)
        WHERE j.scope=${scope} AND l.tag=${hash}`;
    }
  });
  const checkFeedback = Effect.fn("Memory.checkFeedback")(function* (scope: string, id: string) {
    const [linked] = yield* sql`SELECT 1 FROM memory_dependencies d JOIN claims c ON c.id=d.claim
      WHERE d.scope=${scope} AND d.claim=${id} AND c.state IN ('observed','proposed')
      AND EXISTS (SELECT 1 FROM claims WHERE scope=${scope} AND isolation IS NOT NULL) LIMIT 1`;
    if (linked) yield* isolate(scope);
  });
  // Both 0.2.3 and 0.2.4 wrote schema 5. Inspect actual field tags,
  // including imported snapshots, rather than guessing from the version.
  const mapLegacy = Effect.fn("Memory.mapLegacy")(function* (
    scope: string,
    live: boolean,
    stale: Set<string>,
  ) {
    const field = tag(scope, "表达方式");
    const styles = yield* sql<Claim>`SELECT * FROM claims WHERE scope=${scope} AND kind='style'`;
    const [linked] = yield* sql`SELECT 1 FROM turn_links WHERE tag=${field}
      UNION ALL SELECT 1 FROM memory_dependencies WHERE scope=${scope} AND tag=${field}
      UNION ALL SELECT 1 FROM evidence WHERE scope=${scope} AND instr(ref_tags,${field})>0
      UNION ALL SELECT 1 FROM context_fences WHERE tag=${field} LIMIT 1`;
    if (!linked) return;
    const priorApprovals =
      yield* sql<Claim>`SELECT DISTINCT c.* FROM claims c JOIN revisions r ON r.claim=c.id
      WHERE c.scope=${scope} AND c.kind='style' AND r.action='approved'`;
    const owners = new Set(
      (priorApprovals.length ? priorApprovals : styles).map((c) => tag(scope, factKey(c))),
    );
    const [owner] = owners;
    if (owners.size === 1 && owner && !stale.has(field)) {
      yield* sql`UPDATE evidence SET ref_tags=replace(ref_tags,${field},${owner})
        WHERE scope=${scope} AND instr(ref_tags,${field})>0`;
      yield* sql`INSERT OR IGNORE INTO memory_dependencies SELECT scope,claim,${owner}
        FROM memory_dependencies WHERE scope=${scope} AND tag=${field}`;
      yield* sql`DELETE FROM memory_dependencies WHERE scope=${scope} AND tag=${field}`;
      if (live) {
        yield* sql`INSERT OR IGNORE INTO turn_links SELECT seq,${owner} FROM turn_links WHERE tag=${field}`;
        yield* sql`DELETE FROM turn_links WHERE tag=${field}`;
        yield* sql`INSERT INTO context_fences SELECT ${owner},through_seq FROM context_fences WHERE tag=${field}
          ON CONFLICT(tag) DO UPDATE SET through_seq=max(through_seq,excluded.through_seq)`;
        yield* sql`DELETE FROM context_fences WHERE tag=${field}`;
      }
    } else {
      // Keep ambiguous edges out of recall. Record all possible owners on
      // those edges only, so a later erase still reaches their dependents.
      const unknown = tag(scope, "legacy:ambiguous-style");
      const tags = [...owners];
      const impacted = yield* sql<{
        id: string;
      }>`SELECT DISTINCT claim id FROM memory_dependencies WHERE scope=${scope} AND tag=${field}
        UNION SELECT claim FROM evidence WHERE scope=${scope} AND instr(ref_tags,${field})>0`;
      for (const { id } of impacted) {
        for (const hash of [...tags, unknown])
          yield* sql`INSERT OR IGNORE INTO memory_dependencies VALUES(${scope},${id},${hash})`;
      }
      if (!stale.has(field)) {
        yield* sql`DELETE FROM memory_dependencies WHERE tag=${field} AND scope=${scope}`;
        yield* sql`UPDATE evidence SET ref_tags=replace(ref_tags,${field},${[...tags, unknown].join(",")})
        WHERE scope=${scope} AND instr(ref_tags,${field})>0`;
      }
      if (live) {
        if (!stale.has(field)) {
          yield* sql`INSERT OR IGNORE INTO turn_links SELECT seq,${unknown} FROM turn_links WHERE tag=${field}`;
          yield* sql`INSERT OR REPLACE INTO context_fences VALUES(${unknown},(SELECT coalesce(max(seq),0) FROM turns))`;
        }
        for (const hash of tags)
          yield* sql`INSERT OR IGNORE INTO turn_links SELECT seq,${hash} FROM turn_links WHERE tag=${field}`;
        if (!stale.has(field)) {
          yield* sql`DELETE FROM turn_links WHERE tag=${field}`;
          yield* sql`DELETE FROM context_fences WHERE tag=${field}`;
        }
      }
    }
  });
  if (row) {
    const scopes = yield* sql<{
      scope: string;
    }>`SELECT scope FROM claims UNION SELECT persona ->> '$.id' scope FROM conversations`;
    for (const { scope } of scopes)
      yield* sql.withTransaction(Effect.andThen(mapLegacy(scope, true, blocked), isolate(scope)));
  }
  const apply = Effect.fn("Memory.apply")(function* (entry: Entry, index: number) {
    const scope = entry.scope;
    if (entry.withdrawals && entry.source !== undefined) {
      for (const hash of entry.withdrawals)
        yield* sql`INSERT INTO context_fences VALUES(${hash},${entry.source})
          ON CONFLICT(tag) DO UPDATE SET through_seq=max(through_seq,excluded.through_seq)`;
    }
    if (entry.action === "forget") {
      rememberTerms(entry);
      const stale = new Set(hashes(entry));
      for (const key of stale) blocked.add(key);
      yield* reconcile(scope, stale, new Set(entry.partial), true);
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
            if (entry.message) {
              const [turn] = yield* sql<{
                conversation_id: string;
                request_id: string;
              }>`SELECT conversation_id,request_id FROM turns WHERE seq=${entry.source!}`;
              if (
                !turn ||
                entry.message !== tag(scope, turn.conversation_id + ":" + turn.request_id)
              )
                return yield* invalid();
            }
            const rows =
              yield* sql<Claim>`SELECT * FROM claims WHERE scope=${scope} AND state='active'`;
            const tags = new Set(hashes(entry));
            for (const c of rows)
              if (references(c, aliases).some((k) => tags.has(tag(scope, k))))
                yield* sql`UPDATE claims SET state='disputed' WHERE id=${c.id}`;
            for (const hash of tags)
              if (!entry.withdrawals?.includes(hash))
                yield* sql`INSERT OR REPLACE INTO context_fences VALUES(${hash},(SELECT coalesce(max(seq),0) FROM turns))`;
            yield* sql`DELETE FROM turn_links WHERE tag=${"pending:" + entry.source}`;
            yield* sql`UPDATE turns SET memory_receipt=NULL WHERE seq=${entry.source!}`;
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
    source?: { seq: number; conversation_id: string; request_id: string },
    withdrawals: string[] = [],
  ) {
    yield* guard;

    const rows =
      action === "invalidate" && !slot.includes("·") && !additional.length
        ? []
        : yield* sql<Claim>`SELECT * FROM claims WHERE scope=${scope}`;
    const direct = lineage(rows, [slot, ...additional], aliases);
    const related = new Set([...direct].map((k) => tag(scope, k)));
    const loss = action === "forget" ? yield* plan(scope, related, new Set()) : undefined;
    const partial = [...(loss?.partial ?? [])];
    const terms = [...(loss?.terms ?? [])].map((t) => {
      const word = t.normalize("NFKC").toLowerCase();
      return [word.length, tag(scope, "mention:" + word)] as [number, string];
    });
    const entry = {
      scope,
      tag: tag(scope, slot),
      related: [...related],
      ...(terms.length ? { terms } : {}),
      ...(partial.length ? { partial } : {}),
      action,
      ...(source === undefined
        ? {}
        : {
            source: source.seq,
            message: tag(scope, source.conversation_id + ":" + source.request_id),
            withdrawals: withdrawals.map((k) => tag(scope, k)),
          }),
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
  // Previous databases could retain aggregates whose atoms were already
  // erased. Reuse the same loss projection before exposing those databases.
  if (row)
    for (const scope of new Set(
      ledger.entries.filter((e) => e.action === "forget").map((e) => e.scope),
    )) {
      const entries = ledger.entries.filter((e) => e.scope === scope && e.action === "forget");
      yield* sql.withTransaction(
        reconcile(
          scope,
          new Set(entries.flatMap(hashes)),
          new Set(entries.flatMap((e) => e.partial ?? [])),
          true,
        ),
      );
    }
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
      version: 5 as const,
      scope,
      vault: ledger.id,
      watermark: ledger.entries.length,
      claims: [...claims],
      dependencies: [...(yield* dependencies(scope))],
      evidence: evidence.map((e) => ({ ...e, subject: subject(e.act ?? null, e.conversation) })),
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
    const claims = data.claims.filter((c) => !(legacyErasure && c.origin === "feedback"));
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
      // Pre-binding snapshots contain neither speaker metadata nor a
      // transcript with which to disambiguate an extracted fragment.
      if (!e.subject && e.conversation) {
        if (e.act === "review" || e.act === "deny") e.quote_start = null;
        if (e.basis) e.basis_start = null;
      }
      const { subject: _subject, ...stored } = e;
      yield* sql`INSERT INTO evidence ${sql.insert(stored)}`;
    }
    for (const r of data.revisions)
      if (ids.has(r.claim)) yield* sql`INSERT INTO revisions ${sql.insert(r)}`;
    for (const d of data.dependencies ?? [])
      if (ids.has(d.claim)) yield* sql`INSERT INTO memory_dependencies ${sql.insert({ ...d })}`;
    if (data.version < 5) {
      // A pre-erasure snapshot may predate per-value style tags. The field
      // tombstone belongs to that generation only, never to future styles.
      if (
        ledger.entries
          .slice(data.watermark)
          .some((e) => e.scope === scope && hashes(e).includes(tag(scope, "表达方式")))
      )
        for (const c of claims) if (c.kind === "style") stale.add(tag(scope, factKey(c)));
      yield* mapLegacy(scope, false, stale);
    }
    yield* isolate(scope);
    if (stale.size || partial.size) {
      const loss = yield* reconcile(scope, stale, partial, false);
      if (legacyErasure) {
        const missing = [
          ...lineage(
            data.claims,
            data.claims
              .filter((c) => references(c, aliases).some((k) => blocked.has(tag(scope, k))))
              .map(factKey),
            aliases,
          ),
        ].filter((k) => !blocked.has(tag(scope, k)));
        if (missing.length) yield* record(scope, missing[0]!, "forget", missing.slice(1));
      }
      return claims.filter((c) => !loss.removed.has(c.id));
    }
    return claims;
  });
  return {
    record,
    reconcile,
    checkFeedback,
    tag,
    blocked,
    forgotten,
    mentions,
    dump,
    backup,
    restore,
    guard,
    head: () => vault.head(),
  };
});
