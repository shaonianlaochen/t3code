// @effect-diagnostics nodeBuiltinImport:off -- The v4 fixture must match the old AES-GCM wire format.
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
// Controlled observations are test inputs at the analysis/commit boundary.
// Nothing in this file is loaded by the runtime or a model prompt.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { extract, protectedField, type Candidate } from "../src/memory/dream.ts";
import { canonical, normalize } from "../src/memory/identity.ts";
import { bindEvidence } from "../src/memory/provenance.ts";
import { validateAnalysis } from "../src/memory/semantic.ts";

export const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export const hash = (s: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(s).digest("hex");
export interface Suggestion {
  op: "retract" | "assert" | "replace";
  key: string;
  value?: string;
  claimed_old?: string;
  subject: string;
  source: { quote: string; message_id: string; start_cp: number; end_cp: number };
}
export interface Legacy {
  facts: {
    key: string;
    value: string;
    legacy_id: string;
    source_id: string;
    accepted_order: number;
  }[];
  source_map: Record<string, string>;
  identity_map: Record<string, string>;
  source_records: {
    legacy_source_id: string;
    current_source_id: string;
    text: string;
    accepted_order: number;
    subject: string;
  }[];
  ledger: { fact_id: string; op: string; accepted_order: number }[];
  approvals: { id: string }[];
}
export interface Event extends Legacy {
  step: number;
  type: string;
  message_id: string;
  session: string;
  text: string;
  speaker: string;
  analysis: string;
  accepted_order: number;
  candidates: Suggestion[];
  key: string;
  snapshot_id: string;
  approval_id: string;
  support: string;
}

// Normalization is confined to fixture labels. Persist only the actual Chinese
// fragment, never a logical answer string or a dictionary key as its value.
const labels = new Map(
  Object.entries({
    white: "白色",
    gray: "灰色",
    blue: "蓝色",
    lavender: "浅紫色",
    redwood: "红木",
    stripe: "条纹",
    round: "圆形",
    short: "短",
    warm: "温柔",
    bullets: "要点",
  }),
);
export const decodeValue = (s: string) => labels.get(s) ?? s;
const boundaries = /[。！？!?，,；;\n]/u;
export function project(m: Event, c: Suggestion) {
  const { source: s, op, key, subject, claimed_old } = c;
  const cp = Array.from(m.text);
  const text = cp.slice(s.start_cp, s.end_cp).join("");
  const start = cp.slice(0, s.start_cp).join("").length;
  if (
    m.speaker !== "user" ||
    subject !== "user" ||
    s.message_id !== m.message_id ||
    !Number.isSafeInteger(s.start_cp) ||
    !Number.isSafeInteger(s.end_cp) ||
    s.start_cp < 0 ||
    s.end_cp <= s.start_cp ||
    s.end_cp > cp.length ||
    text !== s.quote ||
    protectedField.test(m.text)
  )
    return;
  const full = extract(m.text);
  const deny = op === "retract";
  const literal = c.value !== undefined && c.value !== "like" ? decodeValue(c.value) : undefined;
  for (const item of full) {
    if (Boolean(item.denial) !== deny || (op === "replace" && claimed_old !== item.previous))
      continue;
    const checked = validateAnalysis(
      encodeJson({
        act: deny ? "deny" : op === "replace" ? "correct" : "assert",
        field: item.slot.split("·")[0],
        value: item.value,
        quote: m.text,
        previous: claimed_old ?? "",
        subject,
        assistant_span: "",
      }),
      m.text,
      "",
    );
    if (typeof checked === "string") continue;
    for (const x of checked)
      for (const proof of bindEvidence(x, m.text, "") ?? []) {
        if (
          proof.start !== start ||
          proof.quote !== text ||
          (literal && !proof.item.value.includes(literal))
        )
          continue;
        return { item: x, slot: proof.item.slot, value: proof.item.value, layer: "validated" };
      }
  }
  if (
    full.length ||
    (s.start_cp && !boundaries.test(cp[s.start_cp - 1]!)) ||
    (s.end_cp < cp.length && !boundaries.test(cp[s.end_cp]!))
  )
    return;
  // At the storage seam a DSL candidate can use a literal unsupported by
  // the public schema. Require an anchored speaker, polarity and unique span.
  if (/[“”「」？?假猜]/u.test(text)) return;
  if (m.text !== text && !text.startsWith("我")) return;
  const clause = op === "replace" ? text : text.split(boundaries)[0]!;
  const negated = /不|没|并非|从未/.test(clause);
  if (op !== "replace" && negated !== deny) return;
  const pref = /^(?:我)?(?:现在|不再?|也|仍然?|还是|重新|已经)*(?:喜欢|偏爱|爱)(.+?)了?$/u.exec(
    clause,
  );
  let item: Candidate;
  if (pref) {
    const value = normalize(pref[1]!);
    if (literal && !value.includes(literal)) return;
    item = {
      kind: "preference",
      slot: canonical("喜好", value),
      value,
      excerpt: text,
      denial: deny,
    };
  } else {
    if (
      !literal ||
      !clause.includes(literal) ||
      clause.indexOf(literal) !== clause.lastIndexOf(literal)
    )
      return;
    if (
      op === "replace" &&
      (!claimed_old || claimed_old === literal || !clause.includes(claimed_old))
    )
      return;
    const field =
      key === "home.town" ? "居住地" : key === "drink.default" ? "饮品" : "fixture." + key;
    item = {
      kind: field === "饮品" ? "preference" : "fact",
      slot: field,
      value: literal,
      excerpt: text,
      denial: deny,
      replaces: op === "replace" || /改|变更|换成/u.test(clause),
      ...(claimed_old ? { previous: claimed_old } : {}),
    };
  }
  return { item, slot: item.slot, value: item.value, layer: "storage" };
}

// Construct only the pre-migration input. This is the authenticated logical
// v4 format used by 0.2.3, including its post-watermark invalidation entries.
export const oldSnapshot = Effect.fn("Fixture.v4")(function* (dir: string, fixture: Legacy) {
  const fs = yield* FileSystem.FileSystem;
  const home = dir + "/memory-vault";
  yield* fs.makeDirectory(home, { mode: 0o700 });
  const secret = NodeCrypto.randomBytes(32),
    vault = NodeCrypto.randomUUID(),
    id = NodeCrypto.randomUUID(),
    scope = "one";
  const encode = (domain: string, data: unknown) => {
    const iv = NodeCrypto.randomBytes(12);
    const cipher = NodeCrypto.createCipheriv("aes-256-gcm", secret, iv);
    cipher.setAAD(Buffer.from(domain));
    const body = Buffer.concat([cipher.update(encodeJson(data)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  };
  const entries: {
    action: string;
    scope: string;
    tag: string;
    related: string[];
    source: number;
    previous: string;
  }[] = [];
  let ledger = encode("ledger", { id: vault, entries });
  const claims = fixture.facts.map((f) => ({
    id: f.legacy_id,
    scope,
    kind: "fact",
    slot: fixture.identity_map[f.legacy_id] ?? f.legacy_id,
    value: f.value,
    origin: "user",
    state: "active",
    prior: null,
    created: DateTime.formatIso(DateTime.makeUnsafe(1000 * f.accepted_order)),
    ended: null,
  }));
  const evidence = fixture.facts.flatMap((f, i) => {
    const s = fixture.source_records.find(
      (r) =>
        r.legacy_source_id === f.source_id &&
        r.current_source_id === fixture.source_map[f.source_id],
    );
    if (!s) return [];
    if (
      s.subject !== "user" ||
      s.accepted_order !== f.accepted_order ||
      !s.text.includes(f.key) ||
      !s.text.includes(f.value)
    )
      throw Error("legacy input mismatch");
    return [
      {
        scope,
        claim: f.legacy_id,
        conversation: "legacy",
        request: s.current_source_id,
        quote: s.text,
        quote_start: 0,
        basis: null,
        basis_start: null,
        ref_tags: null,
        act: "assert",
        observed: claims[i]!.created,
      },
    ];
  });
  const snapshot = encode("backup:" + id, {
    version: 4,
    vault,
    head: hash(ledger),
    watermark: 0,
    scope,
    claims,
    evidence,
    dependencies: [],
    revisions: [],
  });
  for (const change of fixture.ledger) {
    const c = claims.find((r) => r.id === change.fact_id);
    if (
      !c ||
      change.op !== "retract" ||
      fixture.facts.some((f) => f.accepted_order >= change.accepted_order)
    )
      throw Error("unsupported ledger");
    const tag = NodeCrypto.createHmac("sha256", secret)
      .update(encodeJson([scope, c.slot]))
      .digest("hex");
    entries.push({
      scope,
      action: "invalidate",
      tag,
      related: [tag],
      previous: hash(ledger),
      source: change.accepted_order,
    });
    ledger = encode("ledger", { id: vault, entries });
  }
  for (const [file, bytes] of Object.entries({ key: secret, ledger, [id + ".backup"]: snapshot }))
    yield* fs.writeFile(home + "/" + file, bytes, { mode: 0o600 });
  return { id, head: hash(ledger) };
});
