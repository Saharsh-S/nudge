// Shared by the server and the screen, so nothing here may use Node or the database.
import type { Channel } from "./channels.ts";
import type { DraftKind, DraftText } from "./draftTypes.ts";
import type { FollowUp, Note } from "./followUpTypes.ts";
import type { Prospect } from "./prospectTypes.ts";

export const STAGES = ["drafting", "sent", "replied", "booked", "met", "declined", "closed"] as const;
export type Stage = (typeof STAGES)[number];

export const EVENT_KINDS = ["sent", "replied", "booked", "met", "declined", "closed"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const STAGE_LABELS: Record<Stage, string> = {
  drafting: "Drafting",
  sent: "Sent",
  replied: "Replied",
  booked: "Booked",
  met: "Met",
  declined: "Declined",
  closed: "Closed",
};

export const MAX_EVENT_NOTE_LENGTH = 500;

export type TrackerEvent = {
  id: number;
  prospectId: number;
  draftId: number | null;
  kind: EventKind;
  /** Which kind of message was sent. Only means something for "sent". */
  draftKind: DraftKind;
  channel: Channel;
  note: string;
  createdAt: string;
  finalSubject: string;
  finalBody: string;
};

export type TrackerRow = {
  id: number;
  name: string;
  role: string;
  company: string;
  email: string;
  channel: Channel | null;
  lastContactAt: string | null;
  stage: Stage;
  doNotContact: boolean;
  latestEventId: number | null;
  latestNote: string;
  eventCount: number;
};

export type DuplicateMatch = {
  id: number;
  name: string;
  company: string;
  email: string;
  stage: Stage;
  lastContactAt: string | null;
  doNotContact: boolean;
  reason: "same_name_and_company" | "same_email" | "already_contacted";
};

export type TrackerDetail = Prospect & {
  stage: Stage;
  channel: Channel | null;
  lastContactAt: string | null;
  events: TrackerEvent[];
  /** Null when there's nothing to follow up on. */
  followUp: FollowUp | null;
  /** Pasted replies and chat notes, newest first. */
  notes: Note[];
  /** What was sent to ask for a chat, oldest first. */
  outreach: DraftText[];
  duplicates: DuplicateMatch[];
};
