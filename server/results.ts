import type { DatabaseSync } from "node:sqlite";
import { CHANNEL_LABELS, CHANNELS, type Channel } from "./channels.ts";
import type { DraftKind } from "./draftTypes.ts";
import { localDate } from "./followUpTypes.ts";
import { type Group, MIN_GROUP, REPLY_DAYS, type Results, type Week } from "./resultTypes.ts";
import type { EventKind } from "./trackerTypes.ts";
import { medianMinutes } from "./trialTypes.ts";

type Event = {
  id: number;
  prospectId: number;
  kind: EventKind;
  draftKind: DraftKind;
  channel: Channel;
  seconds: number;
  createdAt: string;
  origin: "ai" | "user" | null;
};
/** A message asking for a chat, and whether it was the one that got an answer. */
type Ask = { day: string; channel: Channel; origin: Event["origin"]; followUp: number; answered: boolean };

const DAY = 24 * 60 * 60 * 1000;
// Dates are counted in UTC, where every day has 24 hours, so clock changes can't shift one.
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const monday = (day: string) => shift(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
const dayOf = ({ createdAt }: Event) => localDate(new Date(createdAt));

/** Booking, meeting and declining are answers too, even if "Replied" was never pressed. Closing isn't. */
const ANSWERS: EventKind[] = ["replied", "booked", "met", "declined"];

const group = (label: string, asks: Ask[]): Group => {
  const answered = asks.filter((ask) => ask.answered).length;
  return {
    label,
    messages: asks.length,
    answered,
    rate: asks.length < MIN_GROUP ? null : Math.round((answered / asks.length) * 100),
  };
};

/** One person's messages asking for a chat. An answer counts for the last message sent before it. */
function asksOf(events: Event[]): Ask[] {
  let followUps = 0;
  const sent = events
    .filter(({ kind, draftKind }) => kind === "sent" && (draftKind === "first" || draftKind === "follow_up"))
    .map((event) => ({ event, day: dayOf(event), followUp: event.draftKind === "follow_up" ? ++followUps : 0 }));
  const answer = events.find(({ kind }) => ANSWERS.includes(kind));
  // Compared by day, because a change recorded later has a date but no real time. Within a day, by order.
  const before = answer
    ? sent.filter(({ event, day }) => day < dayOf(answer) || (day === dayOf(answer) && event.id < answer.id))
    : [];
  const asked = before.toSorted((a, b) => a.day.localeCompare(b.day) || a.event.id - b.event.id).at(-1);
  return sent.map((one) => ({
    day: one.day,
    channel: one.event.channel,
    origin: one.event.origin,
    followUp: one.followUp,
    answered: one === asked,
  }));
}

/** Everything on the Results page, counted from the same events the Tracker shows. */
export function readResults(db: DatabaseSync, now = new Date()): Results {
  const events = db
    .prepare(
      `SELECT e.id, e.prospect_id AS prospectId, e.kind, e.draft_kind AS draftKind, e.channel,
              e.active_seconds AS seconds, e.created_at AS createdAt, a.origin
       FROM events e LEFT JOIN drafts d ON d.id = e.draft_id LEFT JOIN angles a ON a.id = d.angle_id
       ORDER BY e.id`,
    )
    .all() as Event[];
  const people = new Map<number, Event[]>();
  for (const event of events) people.set(event.prospectId, [...(people.get(event.prospectId) ?? []), event]);

  const sent = events.filter(({ kind }) => kind === "sent");
  /** The day each person first got this far. */
  const firstDays = (kind: EventKind) =>
    [...people.values()].flatMap((theirs) => {
      const days = theirs.filter((event) => event.kind === kind).map(dayOf).sort();
      return days.length > 0 ? [days[0]!] : [];
    });
  const reached = { replied: firstDays("replied"), booked: firstDays("booked"), met: firstDays("met") };

  const count = (within: (day: string) => boolean): Omit<Week, "start"> => {
    const messages = sent.filter((event) => within(dayOf(event)));
    // Messages marked as sent in the Tracker have no time, which isn't the same as taking none.
    const seconds = messages.map((event) => Number(event.seconds)).filter((value) => value > 0);
    return {
      sent: messages.length,
      minutes: medianMinutes(seconds),
      timed: seconds.length,
      replied: reached.replied.filter(within).length,
      booked: reached.booked.filter(within).length,
      met: reached.met.filter(within).length,
    };
  };

  const today = localDate(now);
  const days = [...sent.map(dayOf), ...Object.values(reached).flat()].sort();
  const weeks: Week[] = [];
  if (days.length > 0) {
    for (let start = monday(days.at(-1)! > today ? days.at(-1)! : today); start >= monday(days[0]!); start = shift(start, -7)) {
      const end = shift(start, 7);
      weeks.push({ start, ...count((day) => day >= start && day < end) });
    }
  }

  const asks = [...people.values()].flatMap(asksOf);
  const settled = asks.filter(({ day }) => day <= shift(today, -REPLY_DAYS));
  const by = (options: [label: string, matches: (ask: Ask) => boolean][]) =>
    options.map(([label, matches]) => group(label, settled.filter(matches))).filter(({ messages }) => messages > 0);
  const mostFollowUps = Math.max(0, ...settled.map(({ followUp }) => followUp));
  return {
    weeks,
    total: count(() => true),
    overall: group("All messages", settled),
    waiting: asks.length - settled.length,
    comparisons: [
      { title: "Channel", groups: by(CHANNELS.map((channel) => [CHANNEL_LABELS[channel], (ask) => ask.channel === channel])) },
      {
        title: "Reason",
        groups: by([
          ["Suggested by me", ({ origin }) => origin === "ai"],
          ["Written by you", ({ origin }) => origin === "user"],
          ["Not recorded", ({ origin }) => origin === null],
        ]),
      },
      {
        title: "First message or follow-up",
        groups: by(
          Array.from({ length: mostFollowUps + 1 }, (_, number) => [
            number === 0 ? "First message" : `Follow-up ${number}`,
            ({ followUp }) => followUp === number,
          ]),
        ),
      },
    ],
  };
}

// Only labels and numbers written by the app go in these files, so nothing needs quoting.
const toCsv = (rows: (string | number | null)[][]) => rows.map((row) => row.map((cell) => cell ?? "").join(",")).join("\r\n") + "\r\n";

export const weeksCsv = ({ weeks, total }: Results): string =>
  toCsv([
    ["week_starting", "sent", "median_active_minutes", "messages_timed", "replied", "booked", "met"],
    ...weeks.toReversed().map((week) => [week.start, week.sent, week.minutes, week.timed, week.replied, week.booked, week.met]),
    ["total", total.sent, total.minutes, total.timed, total.replied, total.booked, total.met],
  ]);

export const repliesCsv = ({ overall, comparisons }: Results): string =>
  toCsv([
    ["compared_by", "group", "messages", "answered", "reply_rate_percent", "note"],
    ...[{ title: "Everything", groups: [overall] }, ...comparisons].flatMap(({ title, groups }) =>
      groups.map(({ label, messages, answered, rate }) => [title, label, messages, answered, rate, rate === null ? "Too early to tell" : ""]),
    ),
  ]);
