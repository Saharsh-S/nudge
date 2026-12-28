// Shared by the server and the screen, so nothing here may use Node or the database.
import type { AiError } from "./ai/events.ts";
import type { Channel } from "./channels.ts";
import type { HandoffVia } from "./handoff.ts";
import type { Kept } from "./ownWords.ts";
import type { SentRecord } from "./trialTypes.ts";

export const DRAFT_KINDS = ["first", "follow_up", "reply", "thank_you"] as const;
export type DraftKind = (typeof DRAFT_KINDS)[number];
export const KIND_LABELS: Record<DraftKind, string> = {
  first: "First message",
  follow_up: "Follow-up",
  reply: "Reply",
  thank_you: "Thank-you note",
};

export type DraftText = { subject: string; body: string };
export type Version = DraftText & {
  id: number;
  author: "ai" | "user";
  /** What the user asked for, or "". */
  instruction: string;
  kept: Kept;
  stopped: boolean;
};
export type Draft = DraftText & {
  id: number;
  channel: Channel;
  kind: DraftKind;
  /** The reason it was written from, if that's still saved. */
  angleId: number | null;
  /** The version the current text came from. */
  versionId: number;
  /** Oldest first. */
  versions: Version[];
  /** Saved when the user marks this message as sent. */
  sent: SentRecord | null;
  /** Set when handed off to Gmail or LinkedIn until confirmed, dismissed, or discarded. */
  handedOffAt: string | null;
  handedOffVia: HandoffVia | "";
};
/**
 * The message being worked on. A first message stays the same one after it's sent, but sending
 * any other kind finishes it, so the next one starts fresh. Drafts come newest first.
 */
export const currentDraft = (drafts: Draft[], channel: Channel, kind: DraftKind): Draft | undefined =>
  drafts.find((one) => one.channel === channel && one.kind === kind && (kind === "first" || !one.sent));

/** Sent while writing: the whole text so far each time. */
export type DraftEvent = ({ type: "draft" } & DraftText) | { type: "done" } | AiError;

export type Selection = { start: number; end: number; text: string };

export const DEFAULT_NOTE_LIMIT = 200;
export const MIN_NOTE_LIMIT = 100;
export const MAX_NOTE_LIMIT = 1000;
export const MAX_SUBJECT_LENGTH = 300;
export const MAX_BODY_LENGTH = 20_000;
export const MAX_INSTRUCTION_LENGTH = 1000;

/** The quick buttons, and what each one asks Claude for. */
export const QUICK: Record<string, string> = {
  Shorter: "Make it clearly shorter, about two thirds of the length. Cut the least useful words first and keep the ask.",
  "More casual": "Make it more casual, while still sounding like the user.",
  "More formal": "Make it a little more formal, while still sounding like the user.",
  "Less generic": "Replace anything that could be sent to anyone with something specific to this person and reason.",
};
/** Offered after the user stops a draft partway. */
export const FINISH = "Finish it";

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
