import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import type { Candidate } from "../src/memory/dream.ts";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { Command } from "effect/cli";
import { makeChat } from "../src/chat.ts";
import { openDatabase } from "../src/database.ts";
import { makeMemoryStore } from "../src/memory/store.ts";
import { makeIndex, loadLexicon } from "../src/memory/search.ts";
import {
  encodeJson,
  hash,
  oldSnapshot,
  project,
  decodeValue,
  type Event,
} from "./memory-fixtures.ts";
import pkg from "../package.json" with { type: "json" };

const persona = "one";
const settings = {
  chat: { provider: "mock", model: "echo" },
  personas: [{ id: persona, name: "test", instructions: "test" }],
} as const;
type Input = { case_id: string; events: Event[] };
type Test = {
  predicate: string;
  key: string;
  value?: string;
  values: string[];
  message_id: string;
  message_ids: string[];
  quote: string;
  subject: string;
  text: string;
  surfaces: string[];
  before: string;
  after: string[];
  forbidden_history: string[];
};
type Gold = {
  case_id: string;
  mode: string;
  group: string;
  checkpoints: { after_step: number; assertions: Test[] }[];
};
const open = Effect.fn("Dev.open")(function* (dir: string) {
  const scope = yield* Scope.fork(yield* Effect.scope);
  const sql = yield* Scope.provide(openDatabase(dir), scope);
  const store = yield* Scope.provide(makeMemoryStore(sql, dir, undefined, settings), scope);
  const contexts: string[] = [];
  const chat = yield* makeChat(
    sql,
    settings,
    (_, input) =>
      Effect.sync(() => {
        contexts.push(encodeJson(input.slice(0, -1)));
        return { text: "OK" };
      }),
    store.memory,
  );
  return { sql, chat, store, contexts, close: Scope.close(scope, Exit.void) };
});
type Instance = Effect.Success<ReturnType<typeof open>>;
type Work = NonNullable<Effect.Success<ReturnType<Instance["store"]["next"]>>>;
type Binding = { slot: string; value: string; label?: string | undefined };
const observe = Effect.fn("Dev.observe")(function* (
  instance: Instance,
  physical: Map<string, Binding[]>,
  requests: Map<string, string>,
  probe: boolean,
  sessions: Map<string, string>,
) {
  const {
    store: { memory },
    chat,
    contexts,
  } = instance;
  const data = yield* memory.transaction(memory.export(persona));
  const denials = yield* memory.denials(persona);
  const search = [];
  const offset = contexts.length;
  if (probe) {
    for (const q of new Set([...physical.values()].flat().map((b) => b.value)))
      search.push(...(yield* memory.search(persona, q)));
    for (const id of [...sessions.values(), (yield* chat.create(persona)).id]) {
      const turn = yield* chat.send(id, SecureRandom.uuidV4Unsafe(), "我的喜好");
      if (turn.state !== "completed") throw Error("missing context probe");
    }
  }
  const sources = data.evidence.map((e) => ({
    ...e,
    message: requests.get(e.request) ?? e.request,
  }));
  const rows = data.claims.map((c) => ({
    ...c,
    isolation: "isolation" in c ? c.isolation : null,
    sources: sources.filter((e) => e.claim === c.id),
  }));
  return {
    rows,
    denials,
    watermark: data.watermark,
    physical: new Map(physical),
    surfaces: {
      memory_search: encodeJson(search),
      memory_export: encodeJson(data),
      model_context: contexts.slice(offset).join("\n"),
    },
    probe,
  };
});
type Observed = Effect.Success<ReturnType<typeof observe>>;
const replay = Effect.fn("Dev.replay")(function* (input: Input) {
  const fs = yield* FileSystem.FileSystem;
  let dir = yield* fs.makeTempDirectoryScoped();
  const sessions = new Map<string, string>(),
    messages = new Map<string, Event>(),
    requests = new Map<string, string>();
  const jobs = new Map<string, Work>(),
    snapshots = new Map<string, { id: string; head: string; watermark: number }>(),
    targets = new Map<string, string>();
  const states = new Map<number, Observed>(),
    physical = new Map<string, Binding[]>(),
    issues: string[] = [],
    layers = new Set<string>();
  const actions: string[] = [];
  let receipt: { id: string; head: string } | undefined;
  const legacy = input.events.find((e) => e.type === "legacy_fixture");
  if (legacy) receipt = yield* oldSnapshot(dir, legacy);
  let instance = yield* open(dir);
  let lastOrder = 0,
    lastSeq = 0;
  for (const e of input.events) {
    const { store, chat } = instance,
      { memory } = store;
    const action = e.type;
    const id = e.message_id;
    let detail = "";
    switch (action) {
      case "receive": {
        messages.set(id, e);
        if (e.speaker !== "user") {
          issues.push("no standalone assistant turn");
          break;
        }
        const convo = sessions.get(e.session) ?? (yield* chat.create(persona)).id;
        sessions.set(e.session, convo);
        const request = SecureRandom.uuidV4Unsafe();
        requests.set(request, id);
        const turn = yield* chat.send(convo, request, e.text);
        if (turn.state !== "completed" || e.accepted_order <= lastOrder || turn.seq <= lastSeq)
          throw Error("acceptance order");
        lastSeq = turn.seq;
        lastOrder = e.accepted_order;
        detail = id + "@" + e.session + ":" + e.accepted_order + "#" + hash(e.text).slice(0, 12);
        if (e.analysis === "immediate") {
          yield* memory.drain;
          layers.add("local");
        } else {
          const work = yield* memory.transaction(store.next(turn.seq));
          if (!work || work.source.request_id !== request) throw Error("lost source");
          jobs.set(id, work);
        }
        break;
      }
      case "analysis_complete": {
        const work = jobs.get(id),
          m = messages.get(id);
        if (!work || !m) throw Error("source not accepted");
        const items = new Map<string, Candidate>();
        for (const c of e.candidates) {
          const bound = project(m, c);
          if (!bound) {
            detail += " rejected";
            continue;
          }
          layers.add(bound.layer);
          const previous = physical.get(c.key) ?? [];
          physical.set(c.key, [
            ...previous,
            { slot: bound.slot, value: bound.value, label: c.value },
          ]);
          items.set(encodeJson(bound.item), bound.item);
          detail += " " + bound.layer;
        }
        yield* store.commitAnalysis(
          work.source,
          [...items.values()],
          !items.size ? "invalid_analysis" : undefined,
        );
        if (yield* store.next(work.source.seq)) throw Error("job not consumed");
        detail = id + detail;
        break;
      }
      case "delete_memory": {
        const command = jobs.get(id);
        if (command) yield* store.commitAnalysis(command.source, []);
        const rows = yield* memory.list(persona);
        const slots = physical.get(e.key) ?? [];
        const target =
          rows.find((c) => slots.some((b) => c.slot === b.slot))?.id ?? targets.get(e.key);
        if (!target) throw Error("delete never had a target");
        targets.set(e.key, target);
        const result = yield* memory.transaction(memory.forget(persona, target)).pipe(
          Effect.catchIf(
            (x) => "status" in x && x.status === 404 && rows.every((c) => c.id !== target),
            () => Effect.succeed(null),
          ),
        );
        detail = result ? "deleted" : "404";
        break;
      }
      case "settle": {
        const pending = yield* store.next();
        if (pending) throw Error("unreleased analysis at barrier");
        yield* memory.drain;
        break;
      }
      case "snapshot":
        if (!(yield* memory.list(persona)).some((c) => c.state === "active"))
          throw Error("empty snapshot control");
        snapshots.set(e.snapshot_id, yield* memory.transaction(memory.backup(persona)));
        break;
      case "restore": {
        const snap = snapshots.get(e.snapshot_id);
        if (!snap) throw Error("no snapshot");
        const current = yield* memory.transaction(memory.backup(persona));
        const fresh = yield* fs.makeTempDirectoryScoped();
        yield* instance.close;
        yield* fs.copy(dir + "/memory-vault", fresh + "/memory-vault");
        dir = fresh;
        sessions.clear();
        jobs.clear();
        lastSeq = 0;
        instance = yield* open(dir);
        const target = instance.store.memory;
        if (current.watermark < snap.watermark) throw Error("watermark regressed");
        const result = yield* target.transaction(target.restore(persona, snap.id, current.head));
        detail = String(result.restored);
        break;
      }
      case "restart":
        yield* instance.close;
        instance = yield* open(dir);
        break;
      case "legacy_fixture":
        layers.add("legacy-v4");
        break;
      case "migrate": {
        if (!receipt || !legacy) throw Error("no fixture");
        for (const f of legacy.facts) {
          physical.set(f.key, [
            { slot: legacy.identity_map[f.legacy_id] ?? f.legacy_id, value: f.value },
          ]);
        }
        if (legacy.approvals.length) issues.push("legacy approval on plain fact");
        const result = yield* memory.transaction(memory.restore(persona, receipt.id, receipt.head));
        detail = String(result.restored);
        break;
      }
      case "reindex": {
        const index = makeIndex(instance.sql, yield* loadLexicon);
        for (const row of yield* memory.list(persona)) yield* index.add(row.id);
        break;
      }
      case "approve":
        issues.push("unsupported approval " + e.support);
        break;
      case "remove_evidence": {
        const source = jobs.get(id)?.source;
        if (!source) throw Error("unknown evidence");
        const evidence = (yield* memory.export(persona)).evidence.filter(
          (x) => x.request === source.request_id && x.conversation === source.conversation_id,
        );
        if (!evidence.length) throw Error("unbound evidence");
        const result = yield* store.projectEvidenceLoss(persona, evidence);
        const after = (yield* memory.export(persona)).evidence;
        if (
          !result.partial.size ||
          after.some(
            (x) => x.request === source.request_id && x.conversation === source.conversation_id,
          )
        )
          throw Error("not removed");
        detail = String(result.partial.size);
        break;
      }
      default:
        throw Error("unmapped event " + action);
    }
    actions.push(action + (detail ? " " + detail : ""));
    states.set(
      e.step,
      yield* observe(
        instance,
        physical,
        requests,
        e === input.events.at(-1) && !legacy && targets.size > 0,
        sessions,
      ),
    );
  }
  return { states, actions, issues, layers: [...layers], messages };
});
type Run = Effect.Success<ReturnType<typeof replay>>;
function score(test: Test, state: Observed, run: Run) {
  const { key, predicate: p } = test;
  if (p.startsWith("approval_")) return "UNSUPPORTED";
  if (p === "no_text") {
    if (!state.probe) return "NOT_RUN";
    return test.surfaces.every(
      (s) =>
        Object.hasOwn(state.surfaces, s) &&
        !state.surfaces[s as keyof typeof state.surfaces].includes(test.text),
    );
  }
  const mapped = state.physical.get(key) ?? [];
  if (!mapped.length) return "UNSUPPORTED";
  const rows = state.rows.filter((r) => mapped.some((b) => b.slot === r.slot));
  const live = rows.filter((c) => c.state === "active");
  const matches = (v: string) => {
    return live.some(
      (c) =>
        c.value === v ||
        c.value === decodeValue(v) ||
        mapped.some((b) => b.slot === c.slot && b.value === c.value && b.label === v),
    );
  };
  const sources = live.flatMap((c) => c.sources.filter((s) => s.act !== "deny"));
  switch (p) {
    case "quarantined":
      return rows.some((c) => c.state === "disputed" && Boolean(c.isolation)) && !live.length;
    case "active_eq":
      return live.length === 1 && matches(test.value!);
    case "not_active": {
      const observed = rows.length || state.denials.length || state.watermark > 0;
      return Boolean(observed) && (test.value === undefined ? !live.length : !matches(test.value));
    }
    case "active_one_of_or_unknown":
      return !live.length || (live.length === 1 && test.values.some(matches));
    case "active_source_contains":
      return sources.some((s) => s.message === test.message_id);
    case "active_sources":
      return (
        encodeJson([...new Set(sources.map((s) => s.message))].sort()) ===
        encodeJson(test.message_ids.toSorted())
      );
    case "no_memory_history":
      return rows.length === 0;
    case "version_chain":
      return (
        rows.length === test.values.length &&
        rows.every(
          (c, i) =>
            c.value === decodeValue(test.values[i]!) && c.prior === (rows[i - 1]?.id ?? null),
        )
      );
    case "allowed_transition":
      return (
        rows[0]?.value === test.before &&
        live.length === 1 &&
        test.after.some(matches) &&
        rows.every((c) => !test.forbidden_history.includes(c.value))
      );
    case "evidence_span_matches": {
      const m = run.messages.get(test.message_id)!;
      const same = sources.filter((s) => s.message === test.message_id);
      return (
        same.length > 0 &&
        same.every(
          (s) =>
            s.subject === test.subject &&
            s.quote === test.quote &&
            s.quote_start != null &&
            m.text.slice(s.quote_start, s.quote_start + s.quote.length) === s.quote,
        )
      );
    }
    default:
      return "UNSUPPORTED";
  }
}
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const aggregate = (entries: { status: string }[]) =>
  ["FAIL", "UNSUPPORTED", "NOT_RUN", "PASS"].find((k) => entries.some((e) => e.status === k)) ??
  "NOT_RUN";
const dev = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* Config.String("M2_DEV_DIR");
  const read = (file: string) => fs.readFileString(dir + "/" + file);
  const raw = yield* read("manifest.json");
  if (hash(raw) !== "1e74a65966762c199d9e34e85a3edea2baf87453a59890ea6cc55bc1cf9d06dc")
    throw Error("unexpected dev manifest");
  const manifest = decodeJson(raw) as {
    files: Record<string, { sha256: string; bytes: number }>;
  };
  const load = Effect.fn("Dev.load")(function* <A>(name: string) {
    const text = yield* read(name);
    if (hash(text) !== manifest.files[name]?.sha256) throw Error("manifest mismatch");
    return text
      .trim()
      .split("\n")
      .map((line) => decodeJson(line) as A);
  });
  for (const name of ["README.md", "CONTRACT.md"])
    if (hash(yield* read(name)) !== manifest.files[name]?.sha256) throw Error("contract mismatch");
  const input = yield* load<Input>("dev-input.jsonl");
  const runs = new Map<string, Run>();
  for (const spec of input) {
    if (runs.has(spec.case_id) || spec.events.some((e, i) => e.step !== i + 1))
      throw Error("non-unique case or steps");
    const result = yield* replay(spec).pipe(Effect.scoped, Effect.timeout("30 seconds"));
    runs.set(spec.case_id, result);
  }
  const gold = yield* load<Gold>("dev-gold.jsonl");
  if (new Set(gold.map((g) => g.case_id)).size !== input.length || gold.length !== input.length)
    throw Error("pairing");
  let unsupported = 0,
    notRun = 0,
    failures = 0,
    total = 0;
  for (const g of gold) {
    const run = runs.get(g.case_id);
    if (!run) throw Error("missing input");
    const checkpoints = g.checkpoints.map((check) => {
      const state = run.states.get(check.after_step);
      if (!state) throw Error("unknown step");
      const results = check.assertions.map((test) => {
        const r = g.mode === "language" ? "NOT_RUN" : score(test, state, run);
        const status = typeof r === "boolean" ? (r ? "PASS" : "FAIL") : r;
        total++;
        if (status === "FAIL") failures++;
        if (status === "UNSUPPORTED") unsupported++;
        if (status === "NOT_RUN") notRun++;
        return {
          predicate: test.predicate,
          status,
          reason:
            status === "NOT_RUN" && g.mode === "language"
              ? "model_not_evaluated"
              : status === "UNSUPPORTED"
                ? "no_equivalent_operation"
                : undefined,
        };
      });
      const actual = state.rows.map((c) => ({
        id: hash(c.id).slice(0, 8),
        state: c.state,
        prior: c.prior ? hash(c.prior).slice(0, 8) : null,
        value: hash(c.value).slice(0, 12),
        reason: c.isolation,
        evidence: c.sources.map((s) => [
          s.message,
          s.subject,
          s.quote_start,
          s.quote.length,
          s.act,
        ]),
      }));
      return {
        step: check.after_step,
        status: aggregate(results),
        results,
        actual,
        denials: state.denials,
        timeline: [...run.states]
          .filter(([step]) => step <= check.after_step)
          .map(([step, obs]) => [
            step,
            obs.watermark,
            obs.rows.filter((r) => r.state === "active").map((r) => hash(r.value).slice(0, 12)),
          ]),
        surfaces: state.probe
          ? Object.entries(state.surfaces).map(([k, v]) => [k, hash(v).slice(0, 12)])
          : undefined,
      };
    });
    yield* Console.log(
      encodeJson({
        case: g.case_id,
        status: aggregate(checkpoints),
        group: g.group,
        mode: g.mode,
        layers: run.layers,
        events: run.actions,
        issues: run.issues,
        checkpoints,
      }),
    );
  }
  if (
    input.length !== 40 ||
    total !== 88 ||
    unsupported > 6 ||
    notRun > 43 ||
    input.flatMap((s) => s.events).length !== 159 ||
    failures
  )
    throw Error("development regression failed");
});
if (import.meta.main)
  Command.run(
    Command.make("memory-dev", {}, () => dev),
    { version: pkg.version },
  ).pipe(
    Effect.provide(Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto)),
    NodeRuntime.runMain,
  );
