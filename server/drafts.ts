import type { DatabaseSync } from "node:sqlite";
import type { Channel } from "./channels.ts";
import { transaction } from "./db.ts";
import { currentDraft, DEFAULT_NOTE_LIMIT, type Draft, type DraftKind, type DraftText, type Version } from "./draftTypes.ts";
import {
  DEFAULT_LINKEDIN_MONTHLY_LIMIT,
  type HandoffVia,
  type LinkedinNoteUsage,
  monthKey,
} from "./handoff.ts";
import { type Kept, ownSpans, ownSubject, partsAt } from "./ownWords.ts";
import type { SampleRow } from "./profile.ts";
import { readDraftSent } from "./trial.ts";

const MAX_EXAMPLES = 3;

type VersionRow = Omit<Version, "kept" | "stopped"> & { kept: string; stopped: number };

export function readDrafts(db: DatabaseSync, prospectId: number): Draft[] {
  const rows = db
    .prepare(
      `SELECT id, channel, kind, angle_id AS angleId, version_id AS versionId, subject, body,
              handed_off_at AS handedOffAt, handed_off_via AS handedOffVia
       FROM drafts
       WHERE prospect_id = ? ORDER BY updated_at DESC, id DESC`,
    )
    .all(prospectId) as Omit<Draft, "versions" | "sent">[];
  const versions = db.prepare(
    "SELECT id, author, instruction, subject, body, kept, stopped FROM draft_versions WHERE draft_id = ? ORDER BY id",
  );
  return rows.map((row) => ({
    ...row,
    versions: (versions.all(row.id) as VersionRow[]).map((version) => ({
      ...version,
      kept: JSON.parse(version.kept) as Kept,
      stopped: version.stopped === 1,
    })),
    sent: readDraftSent(db, row.id),
  }));
}

export function readDraft(db: DatabaseSync, id: number): (Draft & { prospectId: number }) | null {
  const row = db.prepare("SELECT prospect_id AS prospectId FROM drafts WHERE id = ?").get(id);
  if (!row) return null;
  const prospectId = Number(row.prospectId);
  const draft = readDrafts(db, prospectId).find((one) => one.id === id);
  return draft ? { ...draft, prospectId } : null;
}

export const baseOf = (draft: Draft): Version => draft.versions.find(({ id }) => id === draft.versionId)!;
export const isEdited = (draft: Draft): boolean => {
  const base = baseOf(draft);
  return draft.subject !== base.subject || draft.body !== base.body;
};

function addVersion(db: DatabaseSync, draftId: number, version: Omit<Version, "id">): number {
  const { author, instruction, subject, body, kept, stopped } = version;
  return Number(
    db
      .prepare(
        `INSERT INTO draft_versions (draft_id, author, instruction, subject, body, kept, stopped)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(draftId, author, instruction, subject, body, JSON.stringify(kept), Number(stopped)).lastInsertRowid,
  );
}

function show(db: DatabaseSync, draftId: number, versionId: number, { subject, body }: DraftText): void {
  db.prepare("UPDATE drafts SET version_id = ?, subject = ?, body = ?, updated_at = ? WHERE id = ?").run(
    versionId,
    subject,
    body,
    new Date().toISOString(),
    draftId,
  );
}

/** Keeps the user's edits as a version of their own before something replaces them. */
function keepEdits(db: DatabaseSync, draft: Draft): void {
  if (!isEdited(draft)) return;
  const base = baseOf(draft);
  const { subject, body } = draft;
  const kept = { subject: ownSubject(subject, base), parts: partsAt(body, ownSpans(body, base)) };
  addVersion(db, draft.id, { author: "user", instruction: "", subject, body, kept, stopped: base.stopped });
}

export type Written = DraftText & { kept: Kept; instruction: string; stopped: boolean };

/** Saves what Claude wrote as a new version. Nothing earlier is lost. */
export function saveWritten(
  db: DatabaseSync,
  prospectId: number,
  angleId: number | null,
  channel: Channel,
  written: Written,
  kind: DraftKind = "first",
): boolean {
  return transaction(db, () => {
    // Either may have been deleted or marked Do not contact while Claude was writing.
    const row = db.prepare("SELECT do_not_contact AS dnc FROM prospects WHERE id = ?").get(prospectId) as
      | { dnc: number }
      | undefined;
    if (!row || row.dnc === 1) return false;
    const angle = angleId !== null && db.prepare("SELECT 1 FROM angles WHERE id = ?").get(angleId) ? angleId : null;
    const current = currentDraft(readDrafts(db, prospectId), channel, kind);
    if (current) keepEdits(db, current);
    const id =
      current?.id ??
      Number(
        db
          .prepare(
            `INSERT INTO drafts (prospect_id, channel, kind, body, round)
             SELECT ?1, ?2, ?3, '', coalesce(max(round), 0) + 1 FROM drafts
             WHERE prospect_id = ?1 AND channel = ?2 AND kind = ?3`,
          )
          .run(prospectId, channel, kind).lastInsertRowid,
      );
    db.prepare("UPDATE drafts SET angle_id = ? WHERE id = ?").run(angle, id);
    show(db, id, addVersion(db, id, { ...written, author: "ai" }), written);
    return true;
  });
}

export function restoreVersion(db: DatabaseSync, id: number, versionId: number): boolean {
  return transaction(db, () => {
    const draft = readDraft(db, id);
    const version = draft?.versions.find((one) => one.id === versionId);
    if (!draft || !version) return false;
    keepEdits(db, draft);
    show(db, id, versionId, version);
    return true;
  });
}

export function editDraft(db: DatabaseSync, id: number, { subject, body }: DraftText): boolean {
  const { changes } = db
    .prepare("UPDATE drafts SET subject = ?, body = ?, updated_at = ? WHERE id = ?")
    .run(subject, body, new Date().toISOString(), id);
  return changes > 0;
}

export function addActiveSeconds(db: DatabaseSync, id: number, seconds: number): boolean {
  const { changes } = db.prepare("UPDATE drafts SET active_seconds = active_seconds + ? WHERE id = ?").run(seconds, id);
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

/** Records that a draft was opened in Gmail or copied for LinkedIn. Never marks the draft as sent. */
export function recordHandoff(db: DatabaseSync, id: number, via: HandoffVia): boolean {
  const { changes } = db
    .prepare("UPDATE drafts SET handed_off_at = ?, handed_off_via = ? WHERE id = ?")
    .run(new Date().toISOString(), via, id);
  return changes > 0;
}

/** Clears the "Did you send it?" prompt without deleting or marking the draft sent. */
export function dismissHandoff(db: DatabaseSync, id: number): boolean {
  const { changes } = db
    .prepare("UPDATE drafts SET handed_off_at = NULL, handed_off_via = '' WHERE id = ?")
    .run(id);
  return changes > 0;
}

/** Deletes a draft when the user chooses Discard in the handoff prompt. Never marks it sent. */
export function discardDraft(db: DatabaseSync, id: number): boolean {
  const { changes } = db.prepare("DELETE FROM drafts WHERE id = ?").run(id);
  if (changes > 0) db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  return changes > 0;
}

export function readLinkedinMonthlyLimit(db: DatabaseSync): number {
  const row = db.prepare("SELECT value FROM app_info WHERE key = 'linkedin_note_monthly_limit'").get();
  if (!row) return DEFAULT_LINKEDIN_MONTHLY_LIMIT;
  const parsed = Number(row.value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_LINKEDIN_MONTHLY_LIMIT;
}

export function saveLinkedinMonthlyLimit(db: DatabaseSync, limit: number): void {
  db.prepare(
    "INSERT INTO app_info VALUES ('linkedin_note_monthly_limit', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  ).run(String(limit));
}

/** Counts confirmed-sent personalized LinkedIn connection notes in the current calendar month (auto-resets monthly). */
export function readLinkedinNoteUsage(db: DatabaseSync, now: Date = new Date()): LinkedinNoteUsage {
  const month = monthKey(now);
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM events
       WHERE kind = 'sent' AND channel = 'linkedin_note' AND substr(created_at, 1, 7) = ?`,
    )
    .get(month) as { count: number };
  return {
    month,
    used: Number(row?.count ?? 0),
    limit: readLinkedinMonthlyLimit(db),
  };
}

/** The newest person, if the user picked a reason but nothing is written yet. */
export function waitingForDraft(db: DatabaseSync): string | null {
  const row = db
    .prepare(
      `SELECT name FROM prospects WHERE id = (SELECT max(id) FROM prospects)
         AND do_not_contact = 0 AND saved_for_later = 0
         AND EXISTS (SELECT 1 FROM angles WHERE prospect_id = prospects.id AND chosen = 1)
         AND NOT EXISTS (SELECT 1 FROM drafts WHERE prospect_id = prospects.id)`,
    )
    .get();
  return row ? String(row.name) : null;
}
