import type { DatabaseSync } from "node:sqlite";
import type { Channel } from "./channels.ts";
import { transaction } from "./db.ts";
import type { DraftKind, DraftText } from "./draftTypes.ts";
import {
  addBusinessDays,
  DEFAULT_MAX_FOLLOW_UPS,
  DEFAULT_WAIT_DAYS,
  type FollowUp,
  type FollowUpSettings,
  localDate,
  type Note,
  NOTE_EVENT,
  type NoteKind,
  toBusinessDay,
} from "./followUpTypes.ts";
import type { EventKind } from "./trackerTypes.ts";

const setting = (db: DatabaseSync, key: string, fallback: number) =>
  Number(db.prepare("SELECT value FROM app_info WHERE key = ?").get(key)?.value ?? fallback);

export const readFollowUpSettings = (db: DatabaseSync): FollowUpSettings => ({
  waitDays: setting(db, "follow_up_wait_days", DEFAULT_WAIT_DAYS),
  max: setting(db, "follow_up_max", DEFAULT_MAX_FOLLOW_UPS),
});

export function saveFollowUpSettings(db: DatabaseSync, { waitDays, max }: FollowUpSettings): void {
  const save = db.prepare("INSERT INTO app_info VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  save.run("follow_up_wait_days", String(waitDays));
  save.run("follow_up_max", String(max));
}

type SentEvent = { id: number; kind: EventKind; draftKind: DraftKind; channel: Channel; createdAt: string };
type Action = { id: number; eventId: number; kind: "snooze" | "skip"; until: string | null; createdAt: string };

/**
 * Where following up with someone stands, or null when there's nothing to follow up on.
 * Worked out from what's saved each time, so a reply, an ending or Do not contact cancels it by itself.
 */
export function readFollowUp(db: DatabaseSync, prospectId: number, now = new Date()): (FollowUp & { eventId: number }) | null {
  const person = db
    .prepare("SELECT name, company, do_not_contact AS dnc FROM prospects WHERE id = ?")
    .get(prospectId) as { name: string; company: string; dnc: number } | undefined;
  if (!person || person.dnc === 1) return null;
  const events = db
    .prepare(
      `SELECT id, kind, draft_kind AS draftKind, channel, created_at AS createdAt
       FROM events WHERE prospect_id = ? ORDER BY id`,
    )
    .all(prospectId) as SentEvent[];
  // Anything other than a sent message means they answered or it ended, even if something was sent after.
  if (events.some(({ kind }) => kind !== "sent")) return null;
  if (db.prepare("SELECT 1 FROM notes WHERE prospect_id = ?").get(prospectId)) return null;
  const sent = events.filter(({ draftKind }) => draftKind === "first" || draftKind === "follow_up");
  const last = sent.at(-1);
  if (!last) return null;

  const { waitDays, max } = readFollowUpSettings(db);
  const actions = db
    .prepare(
      `SELECT id, event_id AS eventId, kind, until, created_at AS createdAt
       FROM follow_up_actions WHERE prospect_id = ? ORDER BY id`,
    )
    .all(prospectId) as Action[];
  const lastSentOn = localDate(new Date(last.createdAt));
  const current = actions.filter(({ eventId }) => eventId === last.id);
  const move = current.at(-1);
  const dueOn =
    move?.kind === "snooze"
      ? toBusinessDay(move.until!)
      : addBusinessDays(move ? localDate(new Date(move.createdAt)) : lastSentOn, waitDays);
  const used =
    sent.filter(({ draftKind }) => draftKind === "follow_up").length + actions.filter(({ kind }) => kind === "skip").length;
  return {
    prospectId,
    name: person.name,
    company: person.company,
    channel: last.channel,
    lastSentOn,
    dueOn,
    due: dueOn <= localDate(now),
    suggest: used >= max ? "close" : "follow_up",
    used,
    max,
    moved: move?.kind ?? null,
    eventId: last.id,
  };
}

/** Everyone who is due, longest overdue first. */
export function listDue(db: DatabaseSync, now = new Date()): FollowUp[] {
  const ids = db.prepare("SELECT DISTINCT prospect_id AS id FROM events WHERE kind = 'sent' ORDER BY id").all();
  return ids
    .map(({ id }) => readFollowUp(db, Number(id), now))
    .filter((one) => one !== null && one.due)
    .map((one) => one!)
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.prospectId - b.prospectId);
}

/** Moves the due date, earlier or later. A weekend becomes Monday. */
export function snooze(db: DatabaseSync, prospectId: number, until: string, now = new Date()): boolean {
  return act(db, prospectId, "snooze", until, now);
}

/** Uses up this follow-up without sending one. The next step comes after the usual wait. */
export function skip(db: DatabaseSync, prospectId: number, now = new Date()): boolean {
  return act(db, prospectId, "skip", null, now);
}

function act(db: DatabaseSync, prospectId: number, kind: "snooze" | "skip", until: string | null, now: Date): boolean {
  const current = readFollowUp(db, prospectId, now);
  if (!current || (kind === "skip" && current.suggest === "close")) return false;
  db.prepare(
    "INSERT INTO follow_up_actions (prospect_id, event_id, kind, until, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(prospectId, current.eventId, kind, until, now.toISOString());
  return true;
}

/** Takes back the last snooze or skip. */
export function undoMove(db: DatabaseSync, prospectId: number): boolean {
  const current = readFollowUp(db, prospectId);
  if (!current?.moved) return false;
  db.prepare("DELETE FROM follow_up_actions WHERE id = (SELECT max(id) FROM follow_up_actions WHERE event_id = ?)").run(
    current.eventId,
  );
  return true;
}

/** Replies and chat notes, newest first. */
export function readNotes(db: DatabaseSync, prospectId: number): Note[] {
  return db
    .prepare("SELECT id, kind, text, event_id AS eventId, created_at AS createdAt FROM notes WHERE prospect_id = ? ORDER BY id DESC")
    .all(prospectId) as Note[];
}

/** Stages a note doesn't change, because the person is already there or further along. */
const PAST: Record<NoteKind, EventKind[]> = {
  reply: ["replied", "booked", "met", "declined", "closed"],
  chat: ["met", "closed"],
};

/** Saves a pasted reply or what the user typed about a chat, and moves the stage on if needed. */
export function addNote(db: DatabaseSync, prospectId: number, kind: NoteKind, text: string, now = new Date()): boolean {
  return transaction(db, () => {
    if (!db.prepare("SELECT 1 FROM prospects WHERE id = ?").get(prospectId)) return false;
    const events = db
      .prepare("SELECT kind, channel FROM events WHERE prospect_id = ? ORDER BY id DESC")
      .all(prospectId) as { kind: EventKind; channel: Channel }[];
    const stage = events.find((event) => event.kind !== "sent")?.kind;
    let eventId: number | null = null;
    if (!stage || !PAST[kind].includes(stage)) {
      const { lastInsertRowid } = db
        .prepare("INSERT INTO events (prospect_id, kind, channel, created_at) VALUES (?, ?, ?, ?)")
        .run(prospectId, NOTE_EVENT[kind], events[0]?.channel ?? "email", now.toISOString());
      eventId = Number(lastInsertRowid);
    }
    db.prepare("INSERT INTO notes (prospect_id, kind, text, event_id, created_at) VALUES (?, ?, ?, ?, ?)").run(
      prospectId,
      kind,
      text,
      eventId,
      now.toISOString(),
    );
    return true;
  });
}

/** Removes a note, with the stage change that was saved with it. */
export function deleteNote(db: DatabaseSync, id: number): number | null {
  return transaction(db, () => {
    const row = db.prepare("SELECT prospect_id AS prospectId, event_id AS eventId FROM notes WHERE id = ?").get(id);
    if (!row) return null;
    db.prepare("DELETE FROM notes WHERE id = ?").run(id);
    if (row.eventId !== null) db.prepare("DELETE FROM events WHERE id = ?").run(Number(row.eventId));
    return Number(row.prospectId);
  });
}

/** What the user already sent this person to ask for a chat, oldest first. */
export function readOutreach(db: DatabaseSync, prospectId: number): DraftText[] {
  const sent = db
    .prepare(
      `SELECT draft_kind AS kind, final_subject AS subject, final_body AS body FROM events
       WHERE prospect_id = ? AND kind = 'sent' AND draft_kind IN ('first', 'follow_up') AND final_body <> '' ORDER BY id`,
    )
    .all(prospectId) as (DraftText & { kind: DraftKind })[];
  const messages = sent.map(({ subject, body }) => ({ subject, body }));
  if (sent.some(({ kind }) => kind === "first")) return messages;
  // "Sent" pressed in the Tracker saves no text, so the draft is the best record of it.
  const draft = db
    .prepare(
      `SELECT subject, body FROM drafts WHERE prospect_id = ? AND kind = 'first' AND trim(body) <> ''
       ORDER BY updated_at DESC, id DESC LIMIT 1`,
    )
    .get(prospectId) as DraftText | undefined;
  return draft ? [{ subject: draft.subject, body: draft.body }, ...messages] : messages;
}

/** Why a message of this kind can't be written now, or null if it can. */
export function whyNot(db: DatabaseSync, prospectId: number, kind: DraftKind): string | null {
  switch (kind) {
    case "first":
      return null;
    case "follow_up": {
      const current = readFollowUp(db, prospectId);
      if (!current) {
        const sent = db.prepare("SELECT 1 FROM events WHERE prospect_id = ? AND kind = 'sent'").get(prospectId);
        return sent ? "There's nothing to follow up on. They answered, or this one is finished." : "Mark your first message as sent first.";
      }
      if (current.suggest === "close") {
        return "You've followed up enough with this person. You can close it, or allow more follow-ups in the Tracker settings.";
      }
      return readOutreach(db, prospectId).length > 0 ? null : "I don't have the message you sent, so I can't follow up on it.";
    }
    case "reply":
      return readNotes(db, prospectId).some((note) => note.kind === "reply") ? null : "Paste their reply first.";
    case "thank_you":
      return readNotes(db, prospectId).some((note) => note.kind === "chat")
        ? null
        : "Type something about your chat first. I only thank people for what you tell me.";
  }
}
