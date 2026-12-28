// Shared by the server and the screen, so nothing here may use Node or the database.
import type { FollowUp } from "./followUpTypes.ts";
import type { Prep } from "./prospectTypes.ts";

export const DEFAULT_DAILY_GOAL = 5;
export const MAX_DAILY_GOAL = 50;

export type QueueKind = "reply" | "follow_up" | "new";
export type QueueItem = {
  /** Stays the same while the same thing is waiting. */
  key: string;
  kind: QueueKind;
  prospectId: number;
  name: string;
  role: string;
  company: string;
  /** The start of the saved text, for someone whose name isn't known yet. */
  preview: string;
  prep: Prep;
  problem: string;
  /** Set for a follow-up. */
  suggest: FollowUp["suggest"] | null;
};
export type Queue = {
  goal: number;
  /** New people written to today. */
  sentToday: number;
  /** Replies, then follow-ups, then new people up to the goal. */
  items: QueueItem[];
  /** New people beyond today's goal. */
  waiting: number;
  /** People put off until tomorrow. */
  putOff: number;
};
