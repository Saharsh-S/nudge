import type { DatabaseSync } from "node:sqlite";
import type { Channel } from "./channels.ts";
import { transaction } from "./db.ts";
import {
  DEFAULT_NOTE_LIMIT,
  type Draft,
  type DraftText,
  type DraftVersion,
  findProtectedLines,
  type VersionAuthor,
} from "./draftTypes.ts";
import type { SampleRow } from "./profile.ts";

const MAX_EXAMPLES = 3;

type DraftRow = {
  id: number;
  channel: Channel;
  angleId: number | null;
  subject: string;
  body: string;
  edited: number;
  activeSeconds: number;
  protectedLines: string;
  currentVersionId: number | null;
};

function parseProtected(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function readDraftVersions(db: DatabaseSync, draftId: number): DraftVersion[] {
  return db
    .prepare(
      `SELECT id, author, instruction, subject, body, created_at AS createdAt
       FROM draft_versions WHERE draft_id = ? ORDER BY id ASC`,
    )
    .all(draftId) as DraftVersion[];
}

function hydrateDraft(db: DatabaseSync, row: DraftRow): Draft {
  return {
    id: row.id,
    channel: row.channel,
    angleId: row.angleId,
    subject: row.subject,
    body: row.body,
    edited: row.edited === 1,
    activeSeconds: row.activeSeconds,
    protectedLines: parseProtected(row.protectedLines),
    currentVersionId: row.currentVersionId,
    versions: readDraftVersions(db, row.id),
  };
}

export function readDrafts(db: DatabaseSync, prospectId: number): Draft[] {
  const rows = db
    .prepare(
      `SELECT id, channel, angle_id AS angleId, subject, body, edited,
              active_seconds AS activeSeconds, protected_lines AS protectedLines,
              current_version_id AS currentVersionId
       FROM drafts
       WHERE prospect_id = ? AND kind = 'first' ORDER BY updated_at DESC, id DESC`,
    )
    .all(prospectId) as DraftRow[];
  return rows.map((row) => hydrateDraft(db, row));
}

export function readDraft(db: DatabaseSync, id: number): (Draft & { prospectId: number }) | null {
  const row = db
    .prepare(
      `SELECT id, prospect_id AS prospectId, channel, angle_id AS angleId, subject, body, edited,
              active_seconds AS activeSeconds, protected_lines AS protectedLines,
              current_version_id AS currentVersionId
       FROM drafts WHERE id = ?`,
    )
    .get(id) as (DraftRow & { prospectId: number }) | undefined;
  if (!row) return null;
  return { ...hydrateDraft(db, row), prospectId: row.prospectId };
}

export function readDraftByChannel(db: DatabaseSync, prospectId: number, channel: Channel): Draft | null {
  const row = db
    .prepare(
      `SELECT id, channel, angle_id AS angleId, subject, body, edited,
              active_seconds AS activeSeconds, protected_lines AS protectedLines,
              current_version_id AS currentVersionId
       FROM drafts WHERE prospect_id = ? AND channel = ? AND kind = 'first'`,
    )
    .get(prospectId, channel) as DraftRow | undefined;
  return row ? hydrateDraft(db, row) : null;
}

type SaveOptions = {
  author?: VersionAuthor;
  instruction?: string;
  protectedLines?: string[];
  edited?: boolean;
};

/** Saves a draft version in place of the current text for this person and channel, recording history. */
export function saveDraftText(
  db: DatabaseSync,
  prospectId: number,
  angleId: number | null,
  channel: Channel,
  { subject, body }: DraftText,
  options: SaveOptions = {},
): Draft | null {
  const { author = "ai", instruction = "", protectedLines = [], edited = author === "user" } = options;
  return transaction(db, () => {
    if (!db.prepare("SELECT 1 FROM prospects WHERE id = ?").get(prospectId)) return null;
    const now = new Date().toISOString();
    const kept = JSON.stringify(protectedLines);
    const { changes } = db
      .prepare(
        `INSERT INTO drafts (prospect_id, angle_id, channel, subject, body, edited, protected_lines, updated_at)
         SELECT id, (SELECT id FROM angles WHERE id = ?), ?, ?, ?, ?, ?, ? FROM prospects WHERE id = ?
         ON CONFLICT (prospect_id, channel, kind) DO UPDATE SET
           angle_id = COALESCE(excluded.angle_id, drafts.angle_id),
           subject = excluded.subject,
           body = excluded.body,
           edited = excluded.edited,
           protected_lines = excluded.protected_lines,
           updated_at = excluded.updated_at`,
      )
      .run(angleId, channel, subject, body, edited ? 1 : 0, kept, now, prospectId);
    if (changes === 0) return null;

    const existing = db
      .prepare("SELECT id FROM drafts WHERE prospect_id = ? AND channel = ? AND kind = 'first'")
      .get(prospectId, channel) as { id: number };

    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO draft_versions (draft_id, author, instruction, subject, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(existing.id, author, instruction, subject, body, now);

    db.prepare("UPDATE drafts SET current_version_id = ? WHERE id = ?").run(Number(lastInsertRowid), existing.id);
    return readDraftByChannel(db, prospectId, channel);
  });
}

/**
 * Saves manual user edits, updates protected user-typed lines, and records/coalesces a 'user' version.
 * Also optionally updates active_seconds monotonically.
 */
export function editDraft(
  db: DatabaseSync,
  id: number,
  { subject, body }: DraftText,
  activeSeconds?: number,
): boolean {
  return transaction(db, () => {
    const current = readDraft(db, id);
    if (!current) return false;

    const latestAi = [...current.versions].reverse().find((v) => v.author === "ai");
    const protectedLines = findProtectedLines(body, latestAi?.body ?? "", current.protectedLines);
    const nextSeconds =
      activeSeconds !== undefined ? Math.max(current.activeSeconds, Math.floor(activeSeconds)) : current.activeSeconds;
    const now = new Date().toISOString();

    const textChanged = current.subject !== subject || current.body !== body;
    let nextVersionId = current.currentVersionId;

    if (textChanged) {
      const activeVersion = current.versions.find((v) => v.id === current.currentVersionId);
      const isLatestVersion = current.versions.at(-1)?.id === current.currentVersionId;
      // Coalesce consecutive autosaves while the user is typing on their own latest version,
      // but start a new version right after an AI draft or a restored earlier version.
      if (activeVersion && activeVersion.author === "user" && isLatestVersion && activeVersion.instruction === "Your edits") {
        db.prepare("UPDATE draft_versions SET subject = ?, body = ?, created_at = ? WHERE id = ?").run(
          subject,
          body,
          now,
          activeVersion.id,
        );
      } else {
        const { lastInsertRowid } = db
          .prepare(
            `INSERT INTO draft_versions (draft_id, author, instruction, subject, body, created_at)
             VALUES (?, 'user', 'Your edits', ?, ?, ?)`,
          )
          .run(id, subject, body, now);
        nextVersionId = Number(lastInsertRowid);
      }
    }

    db.prepare(
      `UPDATE drafts
       SET subject = ?, body = ?, edited = 1, active_seconds = ?, protected_lines = ?,
           current_version_id = ?, updated_at = ?
       WHERE id = ?`,
    ).run(subject, body, nextSeconds, JSON.stringify(protectedLines), nextVersionId, now, id);
    return true;
  });
}

/** Updates active time spent on a draft without modifying text or versions. */
export function recordActiveSeconds(db: DatabaseSync, id: number, activeSeconds: number): boolean {
  const { changes } = db
    .prepare("UPDATE drafts SET active_seconds = max(active_seconds, ?) WHERE id = ?")
    .run(Math.max(0, Math.floor(activeSeconds)), id);
  return changes > 0;
}

/** Restores any earlier (or later) version from history without discarding other versions. */
export function restoreDraftVersion(db: DatabaseSync, draftId: number, versionId: number): Draft | null {
  return transaction(db, () => {
    const current = readDraft(db, draftId);
    if (!current) return null;
    const target = current.versions.find((v) => v.id === versionId);
    if (!target) return null;

    // Recompute protected lines for the restored snapshot against the nearest preceding AI version.
    const targetIdx = current.versions.findIndex((v) => v.id === versionId);
    const prevAi = current.versions
      .slice(0, targetIdx)
      .reverse()
      .find((v) => v.author === "ai");
    const protectedLines =
      target.author === "user" ? findProtectedLines(target.body, prevAi?.body ?? "", []) : [];
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE drafts
       SET subject = ?, body = ?, edited = ?, protected_lines = ?, current_version_id = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      target.subject,
      target.body,
      target.author === "user" ? 1 : 0,
      JSON.stringify(protectedLines),
      target.id,
      now,
      draftId,
    );
    return readDraftByChannel(db, current.prospectId, current.channel);
  });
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
