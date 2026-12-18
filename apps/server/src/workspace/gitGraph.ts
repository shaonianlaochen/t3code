import {
  VcsRepositoryDetectionError,
  type GitGraphInput,
  type GitGraphPage,
  type GraphCommit,
} from "@t3tools/contracts";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Schema from "effect/Schema";
import type { GitVcsDriver } from "../vcs/GitVcsDriver.ts";

const encodeFingerprint = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const isId = (s: string) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s) && !/^0+$/.test(s);
const encoder = new TextEncoder();
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
const operation = "WorktreeInspector.graph";
const unavailable = () =>
  new VcsRepositoryDetectionError({
    operation,
    cwd: "",
    detail: "Git graph changed, unavailable or too large. Refresh the repository.",
  });
const diffOptions = [
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--ignore-submodules=dirty",
  "--submodule=short",
  "--find-renames",
];

export const readGitGraph = Effect.fn("readGitGraph")(function* (
  git: GitVcsDriver["Service"],
  digest: Digest.Digest["Service"],
  root: string,
  registrations: readonly { path: string; head: string; prunable: boolean }[],
  input: GitGraphInput,
) {
  const run = Effect.fnUntraced(function* (
    args: string[],
    options?: { stdin?: string; optional?: boolean; patch?: boolean },
  ) {
    const partial = options?.patch === true || args[0] === "log";
    const result = yield* git
      .execute({
        operation,
        cwd: root,
        args: ["--no-replace-objects", "-c", "core.fsmonitor=false", ...args],
        env: { GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
        allowNonZeroExit: true,
        timeoutMs: 5000,
        appendTruncationMarker: partial,
        maxOutputBytes: options?.patch
          ? 96 * 1024
          : args[0] === "for-each-ref"
            ? 4 * 1024 * 1024
            : 1024 * 1024,
        ...(options?.stdin !== undefined ? { stdin: options.stdin } : {}),
      })
      .pipe(Effect.mapError(unavailable));
    if ((result.stdoutTruncated && !partial) || (result.exitCode !== 0 && !options?.optional))
      return yield* unavailable();
    return result;
  });
  const offset = input.offset ?? 0;
  const refOffset = input.refOffset ?? 0;
  if (refOffset && input.detail) return yield* unavailable();
  if ((offset || refOffset || input.detail) && !input.snapshot) return yield* unavailable();
  const info = yield* run([
    "for-each-ref",
    "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(symref)",
    "refs/heads",
    "refs/remotes",
    "refs/tags",
  ]);
  const refs: Array<{ name: string; hash: string }> = [];
  let remoteMain: string | null = null;
  for (const line of info.stdout.split("\n")) {
    const [name, object, type, peeled, peeledType, sym] = line.split("\0");
    if (!name) continue;
    if (sym) {
      if (name === "refs/remotes/origin/HEAD" && sym.startsWith("refs/remotes/origin/"))
        remoteMain = sym;
      continue;
    }
    const hash = type === "commit" ? object : peeledType === "commit" ? peeled : null;
    if (hash && isId(hash)) refs.push({ name, hash });
  }
  if (!refs.some((ref) => ref.name === remoteMain)) remoteMain = null;
  const symbolic = yield* run(["symbolic-ref", "-q", "HEAD"], { optional: true });
  const branch = symbolic.exitCode === 0 ? symbolic.stdout.trimEnd() : null;
  const headResult = yield* run(["rev-parse", "--verify", "--quiet", "HEAD"], { optional: true });
  const head = headResult.exitCode === 0 ? headResult.stdout.trim() : null;
  const shallow = (yield* run(["rev-parse", "--is-shallow-repository"])).stdout.trim() === "true";
  if (branch && (refs.find((r) => r.name === branch)?.hash ?? null) !== head)
    return yield* unavailable();
  const tips = new Set(
    refs
      .filter((ref) => ref.name.startsWith("refs/heads/") || ref.name === remoteMain)
      .map((ref) => ref.hash),
  );
  if (head) tips.add(head);
  for (const tree of registrations) if (!tree.prunable && isId(tree.head)) tips.add(tree.head);
  const selected = input.focus;
  const focus = selected
    ? (refs.find((ref) => ref.name === selected)?.hash ?? (tips.has(selected) ? selected : null))
    : null;
  const baseline = refs.find((ref) => ref.name === (input.baseline ?? remoteMain));
  if ((selected && !focus) || (input.baseline && !baseline)) return yield* unavailable();
  const stdin = (focus ? [focus] : [...tips]).join("\n") + "\n";
  const roots =
    shallow && (tips.size || focus)
      ? (yield* run(["rev-list", "--max-parents=0", "--stdin"], { stdin })).stdout
      : null;
  const fingerprint = yield* encodeFingerprint([
    input.projectId,
    input.repository,
    root,
    refs,
    branch,
    head,
    remoteMain,
    registrations,
    shallow,
    selected,
    roots,
  ]).pipe(Effect.mapError(unavailable));
  const snapshot = Hex.encode(yield* digest.digest(Digest.sha256, encoder.encode(fingerprint)));
  if (input.snapshot && input.snapshot !== snapshot) return yield* unavailable();
  const commits: GraphCommit[] = [];
  let next: number | null = null;
  if ((!refOffset || offset) && (tips.size || focus)) {
    const log = yield* run(
      [
        "log",
        "--topo-order",
        "--no-show-signature",
        "--no-notes",
        "--no-decorate",
        "--format=%H%x00%P%x00%ct%x00%s",
        "--skip=" + offset,
        "--max-count=101",
        "--stdin",
      ],
      { stdin },
    );
    let used = 0;
    const records = log.stdout.split("\n");
    // A partial final record can be retried on the next page, unless the first subject alone fills the buffer.
    if (log.stdoutTruncated && records.length > 1) records.pop();
    for (const line of records) {
      if (!line) continue;
      const [hash, parents, time, title] = line.split("\0");
      if (!hash || !isId(hash) || parents === undefined || !time || title === undefined)
        return yield* unavailable();
      const subject = Array.from(title.slice(0, 482)).slice(0, 240).join("");
      const commit = {
        hash,
        parents: parents ? parents.split(" ") : [],
        subject,
        shortened: title !== subject,
        time: Number(time),
      };
      used += bytes(commit);
      if (commits.length >= 100 || used > 128 * 1024) {
        if (!commits.length) return yield* unavailable();
        next = offset + commits.length;
        break;
      }
      commits.push(commit);
    }
    if (log.stdoutTruncated) next = offset + commits.length;
  }
  let detail: GitGraphPage["detail"] = null;
  if (input.detail) {
    const { hash, kind, parent } = input.detail;
    const commit = commits.find((c) => c.hash === hash);
    if (!commit || parent >= Math.max(1, commit.parents.length)) return yield* unavailable();
    let ahead: number | null = null,
      behind: number | null = null,
      base: string | null = null;
    if (baseline && !shallow) {
      const merge = yield* run(["merge-base", "--all", baseline.hash, hash], { optional: true });
      const candidate = merge.stdout.trim();
      if (merge.exitCode === 0 && isId(candidate)) {
        base = candidate;
        const counts = yield* run([
          "rev-list",
          "--left-right",
          "--count",
          baseline.hash + "..." + hash,
        ]);
        const [left, right] = counts.stdout.trim().split(/\s+/).map(Number);
        if (left === undefined || right === undefined) return yield* unavailable();
        ahead = right;
        behind = left;
      }
    }
    const previous = commit.parents[parent];
    const args =
      kind === "commit"
        ? previous
          ? ["diff", ...diffOptions, previous, hash, "--"]
          : shallow
            ? null
            : ["show", "--format=", "--no-show-signature", "--no-notes", ...diffOptions, hash, "--"]
        : kind === "range"
          ? base
            ? ["diff", ...diffOptions, base, hash, "--"]
            : null
          : hash !== head
            ? null
            : kind === "untracked"
              ? ["ls-files", "--others", "--exclude-standard", "--"]
              : ["diff", ...diffOptions, ...(kind === "staged" ? ["--cached", hash] : []), "--"];
    const diff = args ? yield* run(args, { patch: true }) : null;
    let patch = diff?.stdout ?? null;
    while (patch && bytes(patch) > 224 * 1024) patch = patch.slice(0, Math.floor(patch.length / 2));
    detail = {
      ahead,
      behind,
      base,
      patch,
      truncated: !!diff && (diff.stdoutTruncated || patch !== diff.stdout),
    };
  }
  const visible: typeof refs = [];
  let nextRef: number | null = null;
  if (!detail) {
    const hashes = new Set(commits.map((c) => c.hash));
    const priority = new Set([selected, branch, remoteMain, baseline?.name]);
    const candidates = offset
      ? refs.filter((r) => hashes.has(r.hash))
      : [...refs.filter((r) => priority.has(r.name)), ...refs.filter((r) => !priority.has(r.name))];
    let size = 0;
    for (let i = refOffset; i < candidates.length; i++) {
      const ref = candidates[i]!;
      size += bytes(ref) + 1;
      if (size > 96 * 1024 || visible.length >= 500) {
        if (!visible.length) return yield* unavailable();
        nextRef = i;
        break;
      }
      visible.push(ref);
    }
  }
  const page: GitGraphPage = {
    snapshot,
    measuredAt: DateTime.formatIso(yield* DateTime.now),
    head,
    branch,
    remoteMain,
    shallow,
    refs: visible,
    nextRef,
    commits: detail || refOffset ? [] : commits,
    next,
    detail,
  };
  if (bytes(page) > 256 * 1024) return yield* unavailable();
  return page;
});
