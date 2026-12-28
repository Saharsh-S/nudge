// Shared by the server and the screen, so nothing here may use Node or the database.
import type { Channel } from "./channels.ts";
import type { EventKind } from "./trackerTypes.ts";

export type FollowUpSettings = {
  /** Business days to wait after each message. */
  waitDays: number;
  /** Follow-ups per person before suggesting to close. */
  max: number;
};
export const DEFAULT_WAIT_DAYS = 5;
export const MAX_WAIT_DAYS = 60;
export const DEFAULT_MAX_FOLLOW_UPS = 2;
export const HIGHEST_MAX_FOLLOW_UPS = 5;
export const MAX_NOTE_TEXT_LENGTH = 20_000;

export type FollowUp = {
  prospectId: number;
  name: string;
  company: string;
  channel: Channel;
  /** Dates are YYYY-MM-DD in the user's own time zone. */
  lastSentOn: string;
  dueOn: string;
  due: boolean;
  /** What to do when it's due. "close" once there have been enough follow-ups. */
  suggest: "follow_up" | "close";
  /** Follow-ups sent or skipped so far. */
  used: number;
  max: number;
  /** The last thing that moved the date, which can be undone. */
  moved: "snooze" | "skip" | null;
};
export type FollowUpList = { settings: FollowUpSettings; due: FollowUp[] };

export type NoteKind = "reply" | "chat";
export type Note = { id: number; kind: NoteKind; text: string; eventId: number | null; createdAt: string };

/** What saving a note also records, unless the person is already further along. */
export const NOTE_EVENT: Record<NoteKind, EventKind> = { reply: "replied", chat: "met" };

const pad = (value: number) => String(value).padStart(2, "0");

/** The date on the user's own calendar. */
export const localDate = (date: Date): string =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

// Counted in UTC, where every day has 24 hours, so clock changes can't shift a date.
const DAY = 24 * 60 * 60 * 1000;
const toUtc = (day: string) => new Date(`${day}T00:00:00Z`);
const isWeekend = (date: Date) => date.getUTCDay() === 0 || date.getUTCDay() === 6;
const next = (date: Date) => new Date(date.getTime() + DAY);

/** Moves a Saturday or Sunday to Monday. */
export function toBusinessDay(day: string): string {
  let date = toUtc(day);
  while (isWeekend(date)) date = next(date);
  return date.toISOString().slice(0, 10);
}

/** Counts forward in weekdays. Public holidays aren't known, so they count as normal days. */
export function addBusinessDays(day: string, count: number): string {
  let date = toUtc(day);
  for (let left = count; left > 0; ) {
    date = next(date);
    if (!isWeekend(date)) left--;
  }
  return date.toISOString().slice(0, 10);
}
