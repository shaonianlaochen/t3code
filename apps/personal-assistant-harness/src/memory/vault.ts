// @effect-diagnostics nodeBuiltinImport:off -- AES-GCM and fsync of the containing directory are required for the independent erase ledger.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { Failure } from "../config.ts";
import type { Claim } from "./search.ts";

import { identity, lineage, type Aliases } from "./identity.ts";

interface Entry {
  related?: string[];
  scope: string;
  tag: string;
  previous?: string;
  action: "forget" | "correct" | "rollback" | "approve";
}
interface Ledger {
  id: string;
  entries: Entry[];
}
interface Snapshot {
  version: 2 | 3;
  head?: string;
  scope: string;
  vault: string;
  watermark: number;
  claims: Claim[];
  dependencies?: { scope: string; claim: string; tag: string }[];
  evidence: { claim: string }[];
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
        (data.version !== 2 && data.version !== 3) ||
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
  const apply = Effect.fn("Memory.apply")(function* (entry: Entry, index: number) {
    const scope = entry.scope;
    if (entry.action === "forget") {
      const removed = new Set(hashes(entry));
      const rows = yield* sql<Claim>`SELECT * FROM claims WHERE scope=${scope}`;
      const slots = lineage(
        rows,
        rows
          .filter(
            (c) =>
              removed.has(tag(scope, c.slot)) ||
              aliases(identity(c.slot, c.value)).some((k) => removed.has(tag(scope, k))),
          )
          .map((c) => c.slot),
        aliases,
      );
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
      // Only erasures can be replayed from opaque keys. Never expose a rolled-back correction.
      if (entry.action !== "forget") return yield* invalid();
      yield* sql.withTransaction(apply(entry, i + 1));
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
  ) {
    yield* guard;

    const rows = yield* sql<Claim>`SELECT * FROM claims WHERE scope=${scope}`;
    const keys = lineage(rows, [slot, ...additional], aliases);
    const related = new Set([...keys].map((key) => tag(scope, key)));
    if (action === "forget") {
      const deps = yield* sql<{
        slot: string;
        tag: string;
      }>`SELECT c.slot,d.tag FROM memory_dependencies d JOIN claims c ON c.id=d.claim WHERE c.scope=${scope}`;
      for (const hash of related)
        for (const d of deps) if (d.tag === hash) related.add(tag(scope, d.slot));
    }
    const entry = {
      scope,
      tag: tag(scope, slot),
      related: [...related],
      action,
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
    const evidence = yield* sql<{
      claim: string;
    }>`SELECT * FROM evidence WHERE scope=${scope} ORDER BY rowid`;
    const revisions = yield* sql<{
      claim: string;
    }>`SELECT * FROM revisions WHERE scope=${scope} ORDER BY rowid`;
    return {
      version: 3 as const,
      scope,
      vault: ledger.id,
      watermark: ledger.entries.length,
      claims: [...claims],
      dependencies: [
        ...(yield* sql<{
          scope: string;
          claim: string;
          tag: string;
        }>`SELECT * FROM memory_dependencies WHERE scope=${scope}`),
      ],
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
    const affected = (tags: Set<string>) =>
      lineage(
        data.claims,
        data.claims
          .filter(
            (c) =>
              tags.has(tag(scope, c.slot)) ||
              aliases(identity(c.slot, c.value)).some((k) => tags.has(tag(scope, k))),
          )
          .map((c) => c.slot),
        aliases,
      );
    const invalidSlots = affected(stale);
    const dependencies = data.dependencies ?? [];
    for (const slot of invalidSlots) stale.add(tag(scope, slot));
    for (const hash of stale)
      for (const d of dependencies) {
        if (d.tag === hash) {
          const owner = data.claims.find((c) => c.id === d.claim);
          if (owner) stale.add(tag(scope, owner.slot));
        }
      }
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
    if (data.version === 2)
      for (const c of claims) if (c.origin === "user" && c.state === "active") c.state = "disputed";
    const ids = new Set(claims.map((c) => c.id));
    for (const c of claims) yield* sql`INSERT INTO claims ${sql.insert({ ...c })}`;
    for (const e of data.evidence)
      if (ids.has(e.claim)) yield* sql`INSERT INTO evidence ${sql.insert(e)}`;
    for (const r of data.revisions)
      if (ids.has(r.claim)) yield* sql`INSERT INTO revisions ${sql.insert(r)}`;
    for (const d of dependencies)
      if (ids.has(d.claim)) yield* sql`INSERT INTO memory_dependencies ${sql.insert({ ...d })}`;
    if (legacyErasure) {
      const missing = [...affected(blocked)].filter((key) => !blocked.has(tag(scope, key)));
      if (missing.length) yield* record(scope, missing[0]!, "forget", missing.slice(1));
    }
    return claims;
  });
  return { record, tag, blocked, dump, backup, restore, guard, head: () => vault.head() };
});
