import type { DatabaseSync } from "node:sqlite";
import type { DraftKind } from "./draftTypes.ts";
import { listDue } from "./followUps.ts";
import { localDate } from "./followUpTypes.ts";
import type { Prep } from "./prospectTypes.ts";
import { DEFAULT_DAILY_GOAL, type Queue, type QueueItem, type QueueKind } from "./queueTypes.ts";
import type { EventKind } from "./trackerTypes.ts";

export const readDailyGoal = (db: DatabaseSync): number =>
  Number(db.prepare("SELECT value FROM app_info WHERE key = 'daily_goal'").get()?.value ?? DEFAULT_DAILY_GOAL);

export function saveDailyGoal(db: DatabaseSync, goal: number): void {
  db.prepare("INSERT INTO app_info VALUES ('daily_goal', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(
    String(goal),
  );
}

type Row = { id: number; name: string; role: string; company: string; source: string; prep: Prep; problem: string; drafted: number };
type Event = { id: number; prospectId: number; kind: EventKind; draftKind: DraftKind; createdAt: string };
type Mark = { prospectId: number; kind: "later" | "dismiss"; day: string; createdAt: string };

function groupBy<T extends { prospectId: number }>(rows: T[]): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const row of rows) groups.set(row.prospectId, [...(groups.get(row.prospectId) ?? []), row]);
  return groups;
}

/** Everything worth doing today. Worked out from what's saved each time, so closing the app loses nothing. */
export function readQueue(db: DatabaseSync, now = new Date()): Queue {
  const today = localDate(now);
  const goal = readDailyGoal(db);
  const people = db
    .prepare(
      `SELECT id, name, role, company, substr(source_text, 1, 300) AS source, prep, prep_problem AS problem,
         EXISTS (SELECT 1 FROM drafts WHERE prospect_id = prospects.id) AS drafted
       FROM prospects WHERE do_not_contact = 0 ORDER BY id DESC`,
    )
    .all() as Row[];
  const events = groupBy(
    db.prepare("SELECT id, prospect_id AS prospectId, kind, draft_kind AS draftKind, created_at AS createdAt FROM events ORDER BY id").all() as Event[],
  );
  const notes = groupBy(
    db.prepare("SELECT prospect_id AS prospectId, created_at AS createdAt FROM notes WHERE kind = 'reply' ORDER BY id").all() as {
      prospectId: number;
      createdAt: string;
    }[],
  );
  const anyNote = new Set(db.prepare("SELECT DISTINCT prospect_id AS id FROM notes").all().map(({ id }) => Number(id)));
  const marks = groupBy(
    db.prepare("SELECT prospect_id AS prospectId, kind, day, created_at AS createdAt FROM queue_marks ORDER BY id").all() as Mark[],
  );
  const putOff = (id: number) => (marks.get(id) ?? []).some((mark) => mark.kind === "later" && mark.day === today);
  const dismissed = (id: number, since = "") =>
    (marks.get(id) ?? []).some((mark) => mark.kind === "dismiss" && mark.createdAt >= since);

  /** When they last wrote, if that still needs an answer. */
  function unanswered(id: number): string | null {
    const theirs = events.get(id) ?? [];
    const stage = theirs.findLast(({ kind }) => kind !== "sent")?.kind;
    if (stage !== undefined && stage !== "replied" && stage !== "booked") return null;
    const sent = theirs.filter(({ kind }) => kind === "sent");
    const note = notes.get(id)?.at(-1);
    if (note && !sent.some(({ createdAt }) => createdAt >= note.createdAt)) return note.createdAt;
    // "Replied" pressed without pasting the text.
    const replied = theirs.findLast(({ kind }) => kind === "replied");
    return replied && !sent.some((event) => event.id > replied.id) ? replied.createdAt : null;
  }

  const byId = new Map(people.map((person) => [Number(person.id), person]));
  const item = (person: Row, kind: QueueKind, suggest: QueueItem["suggest"] = null): QueueItem => ({
    key: `${kind}-${person.id}`,
    kind,
    prospectId: Number(person.id),
    name: person.name,
    role: person.role,
    company: person.company,
    preview: person.source.trim().split("\n")[0]!.trim().slice(0, 60),
    prep: person.prep,
    problem: person.problem,
    suggest,
  });

  const replies = people
    .map((person) => ({ person, since: unanswered(Number(person.id)) }))
    .filter(({ person, since }) => since !== null && !dismissed(Number(person.id), since))
    .sort((a, b) => a.since!.localeCompare(b.since!)) // Whoever has waited longest.
    .map(({ person }) => item(person, "reply"));
  const followUps = listDue(db, now).map((due) => item(byId.get(due.prospectId)!, "follow_up", due.suggest));
  // Started ones first, then those with reasons ready. Newest first within each.
  const rank = ({ drafted, prep }: Row) => (drafted ? 0 : prep === "ready" ? 1 : prep === "pending" ? 2 : 3);
  const fresh = people
    .filter(({ id }) => !events.has(Number(id)) && !anyNote.has(Number(id)) && !dismissed(Number(id)))
    .sort((a, b) => rank(a) - rank(b))
    .map((person) => item(person, "new"));

  const all = [...replies, ...followUps, ...fresh];
  const open = all.filter(({ prospectId }) => !putOff(prospectId));
  const newOnes = open.filter(({ kind }) => kind === "new");
  const sentToday = [...events.values()].filter((list) =>
    list.some(({ kind, draftKind, createdAt }) => kind === "sent" && draftKind === "first" && localDate(new Date(createdAt)) === today),
  ).length;
  const room = Math.max(0, goal - sentToday);
  return {
    goal,
    sentToday,
    items: [...open.filter(({ kind }) => kind !== "new"), ...newOnes.slice(0, room)],
    waiting: Math.max(0, newOnes.length - room),
    putOff: all.length - open.length,
  };
}

/** Hides someone for today, or until they write again. Answers with an id that can undo it. */
export function markQueue(db: DatabaseSync, prospectId: number, kind: Mark["kind"], now = new Date()): number | null {
  if (!db.prepare("SELECT 1 FROM prospects WHERE id = ?").get(prospectId)) return null;
  return Number(
    db
      .prepare("INSERT INTO queue_marks (prospect_id, kind, day, created_at) VALUES (?, ?, ?, ?)")
      .run(prospectId, kind, localDate(now), now.toISOString()).lastInsertRowid,
  );
}
export const unmarkQueue = (db: DatabaseSync, id: number): boolean =>
  db.prepare("DELETE FROM queue_marks WHERE id = ?").run(id).changes > 0;
