// Shared by the server and the screen, so nothing here may use Node or the database.
import type { Channel } from "./channels.ts";

export type DraftText = { subject: string; body: string };
export type VersionAuthor = "ai" | "user";
export type DraftVersion = DraftText & {
  id: number;
  author: VersionAuthor;
  instruction: string;
  createdAt: string;
};
export type Draft = DraftText & {
  id: number;
  channel: Channel;
  /** The reason it was written from, if that's still saved. */
  angleId: number | null;
  edited: boolean;
  activeSeconds: number;
  protectedLines: string[];
  currentVersionId: number | null;
  versions: DraftVersion[];
};

export type TextSelection = { start: number; end: number };

export const QUICK_REWRITES = [
  { label: "Shorter", instruction: "Make it shorter and tighter without losing the specific reason or the ask." },
  { label: "More casual", instruction: "Make it more casual and relaxed while staying in my voice." },
  { label: "More formal", instruction: "Make it a bit more formal and polished while staying in my voice." },
  { label: "Less generic", instruction: "Make it less generic — cut any filler and keep the opening grounded in the specific reason." },
  { label: "Different angle", instruction: "Take a different angle on this same reason — open and frame it in a fresh way without adding any new facts." },
] as const;

export const DEFAULT_NOTE_LIMIT = 200;
export const MIN_NOTE_LIMIT = 100;
export const MAX_NOTE_LIMIT = 1000;
export const MAX_SUBJECT_LENGTH = 300;
export const MAX_BODY_LENGTH = 20_000;
export const MAX_INSTRUCTION_LENGTH = 1000;
export const MAX_ACTIVE_SECONDS = 86_400; // Cap per draft at 24h to reject bogus values.

const LABEL = "subject:";

/** Splits Claude's reply into subject and body. Also works while it's still arriving. */
export function splitDraft(channel: Channel, reply: string): DraftText {
  const text = reply.trimStart();
  const start = text.slice(0, LABEL.length).toLowerCase();
  if (start !== LABEL) {
    // "Subj" may be the start of the label, so it isn't shown as part of the message yet.
    return { subject: "", body: LABEL.startsWith(start) ? "" : text.trimEnd() };
  }
  const [line = "", ...rest] = text.slice(LABEL.length).split("\n");
  return { subject: channel === "email" ? line.trim().slice(0, MAX_SUBJECT_LENGTH) : "", body: rest.join("\n").trim() };
}

/** Replaces only the selected range in `body`, leaving every character before and after it identical. */
export function replaceSelection(body: string, { start, end }: TextSelection, replacement: string): string {
  const safeStart = Math.max(0, Math.min(start, body.length));
  const safeEnd = Math.max(safeStart, Math.min(end, body.length));
  return body.slice(0, safeStart) + replacement + body.slice(safeEnd);
}

/**
 * Finds non-empty lines the user added or changed relative to the last AI version,
 * plus any previously protected lines that still appear verbatim in `currentBody`.
 */
export function findProtectedLines(currentBody: string, baselineAiBody: string, previous: string[] = []): string[] {
  const aiLines = new Set(baselineAiBody.split("\n").map((line) => line.trim()).filter(Boolean));
  const prevSet = new Set(previous.map((line) => line.trim()).filter(Boolean));
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of currentBody.split("\n")) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const changed = !aiLines.has(trimmed);
    const keptPrev = prevSet.has(trimmed);
    if ((changed || keptPrev) && !seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return result;
}

/**
 * Guarantees every protected user-typed line appears verbatim in a full rewrite.
 * If Claude kept a line verbatim, it stays where Claude placed it; if Claude altered or dropped it,
 * it is reinserted at the same relative position it held in the original body.
 */
export function preserveProtectedLines(rewrittenBody: string, originalBody: string, protectedLines: string[]): string {
  const needed = protectedLines.map((line) => line.trim()).filter(Boolean);
  if (needed.length === 0) return rewrittenBody;

  const missing = needed.filter((line) => !rewrittenBody.includes(line));
  if (missing.length === 0) return rewrittenBody;

  const origLines = originalBody.split("\n");
  const outLines = rewrittenBody ? rewrittenBody.split("\n") : [];

  for (const line of missing) {
    const origIdx = origLines.findIndex((candidate) => candidate.trim() === line);
    if (origIdx < 0 || origLines.length <= 1 || outLines.length === 0) {
      outLines.push(line);
      continue;
    }
    const ratio = origIdx / (origLines.length - 1);
    const insertAt = Math.round(ratio * outLines.length);
    outLines.splice(insertAt, 0, line);
  }
  return outLines.join("\n");
}
