// Works out which words are the user's own, and keeps them exact through a rewrite.
// Shared by the server and the screen, so nothing here may use Node or the database.
import type { DraftText } from "./draftTypes.ts";

/** Which parts of a version are the user's. `parts` is null when all of it is. */
export type Kept = { subject: boolean; parts: string[] | null };
export type Based = DraftText & { kept: Kept };
export type Span = { start: number; end: number };

/** Sentences, or whole lines where there's no punctuation. */
export function sentences(text: string): (Span & { text: string })[] {
  const found = text.matchAll(/\S[^\n]*?(?:[.!?]+["'”’)\]]*(?=\s|$)|(?=\s*(?:\n|$)))/g);
  return [...found].map((match) => ({ start: match.index, end: match.index + match[0].length, text: match[0] }));
}

/** Every sentence the user typed or changed since `base`, plus those that were already theirs in it. */
export function ownSpans(body: string, base: Based): Span[] {
  const kept = count(base.kept.parts ?? []);
  const claude = new Map<string, number>();
  if (base.kept.parts !== null) {
    for (const { text } of sentences(base.body)) if (!take(kept, text)) claude.set(text, (claude.get(text) ?? 0) + 1);
  }
  return sentences(body).filter(({ text }) => !take(claude, text));
}
export const ownSubject = (subject: string, base: Based): boolean => base.kept.subject || subject !== base.subject;
export const hasOwnWords = ({ subject, body }: DraftText, base: Based): boolean =>
  ownSpans(body, base).length > 0 || (subject.trim() !== "" && ownSubject(subject, base));

/** The sentences of `body` that touch any of `spans`, for saving as `Kept.parts`. */
export const partsAt = (body: string, spans: Span[]): string[] =>
  sentences(body)
    .filter((one) => spans.some(({ start, end }) => start < one.end && end > one.start))
    .map(({ text }) => text);

/** Swaps the user's words for markers, so Claude can move around them but never change them. */
export function hideOwnWords(body: string, spans: Span[]): { text: string; parts: string[] } {
  const joined: Span[] = [];
  for (const span of spans) {
    const last = joined.at(-1);
    if (last && body.slice(last.end, span.start).trim() === "") last.end = span.end;
    else joined.push({ ...span });
  }
  let text = "";
  let at = 0;
  joined.forEach(({ start, end }, index) => {
    text += `${body.slice(at, start)}[[KEEP_${index + 1}]]`;
    at = end;
  });
  return { text: text + body.slice(at), parts: joined.map(({ start, end }) => body.slice(start, end)) };
}

/** Puts the user's exact words back. Also works on a reply that's still arriving. */
export function restoreOwnWords(reply: string, parts: string[]): { body: string; spans: Span[]; missing: string[] } {
  const text = reply.replace(/\[(?:\[[A-Z_\d]*\]?)?$/, ""); // Half a marker at the end.
  const missing = new Map(parts.map((part, index) => [index + 1, part]));
  const spans: Span[] = [];
  let body = "";
  let at = 0;
  for (const match of text.matchAll(/\[\[KEEP_(\d+)\]\]/g)) {
    body += text.slice(at, match.index);
    at = match.index + match[0].length;
    const part = missing.get(Number(match[1]));
    if (part === undefined) continue; // Repeated or invented.
    missing.delete(Number(match[1]));
    spans.push({ start: body.length, end: body.length + part.length });
    body += part;
  }
  return { body: body + text.slice(at), spans, missing: [...missing.values()] };
}

function count(items: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return counts;
}
function take(counts: Map<string, number>, item: string): boolean {
  const left = counts.get(item) ?? 0;
  if (left > 0) counts.set(item, left - 1);
  return left > 0;
}
