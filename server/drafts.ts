import type { DatabaseSync } from "node:sqlite";
import type { Channel } from "./channels.ts";
import { DEFAULT_NOTE_LIMIT, type Draft, type DraftText } from "./draftTypes.ts";
import type { SampleRow } from "./profile.ts";

const MAX_EXAMPLES = 3;

export function readDrafts(db: DatabaseSync, prospectId: number): Draft[] {
  const rows = db
    .prepare(
      `SELECT id, channel, angle_id AS angleId, subject, body, edited FROM drafts
       WHERE prospect_id = ? AND kind = 'first' ORDER BY updated_at DESC, id DESC`,
    )
    .all(prospectId) as (Omit<Draft, "edited"> & { edited: number })[];
  return rows.map((row) => ({ ...row, edited: row.edited === 1 }));
}

/** Saves a finished draft in place of the last one for this person and channel. */
export function saveDraftText(
  db: DatabaseSync,
  prospectId: number,
  angleId: number,
  channel: Channel,
  { subject, body }: DraftText,
): boolean {
  // Either may have been deleted while Claude was writing.
  const { changes } = db
    .prepare(
      `INSERT INTO drafts (prospect_id, angle_id, channel, subject, body)
       SELECT id, (SELECT id FROM angles WHERE id = ?), ?, ?, ? FROM prospects WHERE id = ?
       ON CONFLICT (prospect_id, channel, kind) DO UPDATE SET
         angle_id = excluded.angle_id, subject = excluded.subject, body = excluded.body,
         edited = 0, updated_at = excluded.updated_at`,
    )
    .run(angleId, channel, subject, body, prospectId);
  return changes > 0;
}

export function editDraft(db: DatabaseSync, id: number, { subject, body }: DraftText): boolean {
  const { changes } = db
    .prepare("UPDATE drafts SET subject = ?, body = ?, edited = 1, updated_at = ? WHERE id = ?")
    .run(subject, body, new Date().toISOString(), id);
  return changes > 0;
}

/** Up to three samples to imitate: newest first, with the same channel ahead of the rest. */
export function pickSamples(samples: SampleRow[], channel: Channel): SampleRow[] {
  const newest = samples.toSorted((a, b) => b.id - a.id);
  return [
    ...newest.filter((sample) => sample.channel === channel),
    ...newest.filter((sample) => sample.channel !== channel),
  ].slice(0, MAX_EXAMPLES);
}

/** What was last written to other people, so the next message doesn't repeat it. */
export function recentBodies(db: DatabaseSync, exceptProspect: number): string[] {
  return db
    .prepare("SELECT body FROM drafts WHERE prospect_id <> ? ORDER BY updated_at DESC, id DESC LIMIT ?")
    .all(exceptProspect, MAX_EXAMPLES)
    .map(({ body }) => String(body));
}

export const readNoteLimit = (db: DatabaseSync): number =>
  Number(db.prepare("SELECT value FROM app_info WHERE key = 'note_limit'").get()?.value ?? DEFAULT_NOTE_LIMIT);

export function saveNoteLimit(db: DatabaseSync, limit: number): void {
  db.prepare("INSERT INTO app_info VALUES ('note_limit', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(
    String(limit),
  );
}

/** The newest person, if the user picked a reason but nothing is written yet. */
export function waitingForDraft(db: DatabaseSync): string | null {
  const row = db
    .prepare(
      `SELECT name FROM prospects WHERE id = (SELECT max(id) FROM prospects)
         AND EXISTS (SELECT 1 FROM angles WHERE prospect_id = prospects.id AND chosen = 1)
         AND NOT EXISTS (SELECT 1 FROM drafts WHERE prospect_id = prospects.id)`,
    )
    .get();
  return row ? String(row.name) : null;
}
