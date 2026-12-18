import type { Candidate } from "./dream.ts";
import { canonical, multi, normalize, parts } from "./identity.ts";

export function uniqueOffset(text: string, span: string) {
  const index = text.indexOf(span);
  return index >= 0 && index === text.lastIndexOf(span) ? index : undefined;
}

// Both providers pass through this boundary. A model can supply text but
// cannot choose a conversation, speaker or arbitrary offset.
export function bindEvidence(x: Candidate, user: string, assistant: string) {
  const quote = x.excerpt ?? user;
  const start = uniqueOffset(user, quote);
  const basisStart = x.basis ? uniqueOffset(assistant, x.basis) : null;
  if (start === undefined || basisStart === undefined) return;
  const field = x.slot.split("·")[0]!;
  const spans = multi(field) ? parts(x.literal ?? x.value) : [];
  if (spans.length < 2) return [{ item: x, quote, start, basisStart }];
  // A correction or inference about a group cannot be distributed across
  // its members. Preserve only unambiguous, directly asserted lists.
  if (x.previous || x.denial || x.review || x.kind === "interest" || !x.literal) return;
  const at = uniqueOffset(user, x.literal);
  if (at === undefined || spans.some((p) => !p.text.trim() || /[我你他她它]/u.test(p.text))) return;
  return spans.map(({ text, start }) => {
    const value = normalize(text);
    return {
      item: { ...x, part: true, value, slot: canonical(field, value) },
      quote: text,
      start: at + start,
      basisStart,
    };
  });
}
export type Grounded = NonNullable<ReturnType<typeof bindEvidence>>[number];

export function subject(act: string | null, conversation: string | null) {
  if (!conversation) return "owner";
  if (act === "feedback") return "interaction";
  return act ? "user" : "unknown";
}
