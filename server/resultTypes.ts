// Shared by the server and the screen, so nothing here may use Node or the database.

/** Fewer messages than this can't show a rate worth comparing. */
export const MIN_GROUP = 20;
/** People need time to answer, so newer messages aren't in any reply rate. */
export const REPLY_DAYS = 14;

export type Week = {
  /** The Monday it starts on, as YYYY-MM-DD in the user's own time zone. */
  start: string;
  /** Every message marked as sent, as in the Tracker's history. */
  sent: number;
  /** Median active minutes, or null if none were timed. */
  minutes: number | null;
  /** How many messages that median is from. */
  timed: number;
  /** People, each counted once, in the week it first happened. */
  replied: number;
  booked: number;
  met: number;
};
export type Group = {
  label: string;
  /** Messages old enough to count. */
  messages: number;
  answered: number;
  /** A whole percentage, or null when it's too early to tell. */
  rate: number | null;
};
export type Results = {
  /** Newest first, with quiet weeks included. */
  weeks: Week[];
  total: Omit<Week, "start">;
  overall: Group;
  /** Messages asking for a chat that are too new to count. */
  waiting: number;
  comparisons: { title: string; groups: Group[] }[];
};
