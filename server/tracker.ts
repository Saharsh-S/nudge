import type { DatabaseSync } from "node:sqlite";
import type { Channel } from "./channels.ts";
import { transaction } from "./db.ts";
import type { DraftKind } from "./draftTypes.ts";
import { readFollowUp, readNotes, readOutreach } from "./followUps.ts";
import { readProspect } from "./prospects.ts";
import {
  type DuplicateMatch,
  type EventKind,
  type Stage,
  type TrackerDetail,
  type TrackerEvent,
  type TrackerRow,
} from "./trackerTypes.ts";

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsWholePhrase(haystack: string, phrase: string): boolean {
  const clean = normalize(phrase);
  if (clean.length < 2) return false;
  const escaped = escapeRegExp(clean).replace(/\s+/g, "\\s+");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, "iu").test(haystack);
}

/**
 * Derives a prospect's current stage from their saved events (newest first).
 * Answering a reply or saying thanks doesn't move someone back to Sent.
 */
export function deriveStage(events: readonly { kind: EventKind; draftKind: DraftKind }[]): Stage {
  const moved = events.find(({ kind, draftKind }) => kind !== "sent" || (draftKind !== "reply" && draftKind !== "thank_you"));
  return (moved ?? events[0])?.kind ?? "drafting";
}

/** Reads all saved outreach events for one prospect, newest first. */
export function readProspectEvents(db: DatabaseSync, prospectId: number): TrackerEvent[] {
  const rows = db
    .prepare(
      `SELECT id, prospect_id AS prospectId, draft_id AS draftId, kind, draft_kind AS draftKind, channel, note,
              created_at AS createdAt, final_subject AS finalSubject, final_body AS finalBody
       FROM events
       WHERE prospect_id = ?
       ORDER BY id DESC`,
    )
    .all(prospectId) as {
    id: number;
    prospectId: number;
    draftId: number | null;
    kind: EventKind;
    draftKind: DraftKind;
    channel: Channel;
    note: string;
    createdAt: string;
    finalSubject: string;
    finalBody: string;
  }[];
  return rows.map((row) => ({
    ...row,
    id: Number(row.id),
    prospectId: Number(row.prospectId),
    draftId: row.draftId === null ? null : Number(row.draftId),
  }));
}

function buildTrackerRows(db: DatabaseSync): TrackerRow[] {
  const prospects = db
    .prepare(
      `SELECT id, name, role, company, email, do_not_contact AS doNotContact, created_at AS createdAt
       FROM prospects
       ORDER BY id DESC`,
    )
    .all() as {
    id: number;
    name: string;
    role: string;
    company: string;
    email: string;
    doNotContact: number;
    createdAt: string;
  }[];

  const latestDraftStmt = db.prepare(
    `SELECT channel, updated_at AS updatedAt FROM drafts WHERE prospect_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1`,
  );

  const newest = new Map<number, string>();
  const rows: TrackerRow[] = prospects.map((p) => {
    const id = Number(p.id);
    const events = readProspectEvents(db, id);
    const latestEvent = events[0];
    const latestDraft = latestDraftStmt.get(id) as { channel: Channel; updatedAt: string } | undefined;
    const stage = deriveStage(events);
    const channel: Channel | null = latestEvent?.channel ?? latestDraft?.channel ?? null;
    // Only for the order of the list. Saving or drafting isn't contact.
    newest.set(id, latestEvent?.createdAt ?? latestDraft?.updatedAt ?? p.createdAt);
    return {
      id,
      name: p.name,
      role: p.role,
      company: p.company,
      email: p.email,
      channel,
      lastContactAt: latestEvent?.createdAt ?? null,
      stage,
      doNotContact: p.doNotContact === 1,
      latestEventId: latestEvent?.id ?? null,
      latestNote: latestEvent?.note ?? "",
      eventCount: events.length,
    };
  });

  return rows.sort((a, b) => {
    const cmp = newest.get(b.id)!.localeCompare(newest.get(a.id)!);
    return cmp !== 0 ? cmp : b.id - a.id;
  });
}

/** Lists tracker contacts with optional text search and stage filter. */
export function listTracker(
  db: DatabaseSync,
  { query = "", stage = "all" }: { query?: string; stage?: Stage | "all" } = {},
): TrackerRow[] {
  const q = normalize(query);
  return buildTrackerRows(db).filter((row) => {
    if (stage !== "all" && row.stage !== stage) return false;
    if (!q) return true;
    const haystack = normalize([row.name, row.role, row.company, row.email, row.latestNote].join(" "));
    return haystack.includes(q);
  });
}

/**
 * Finds previously saved/contacted duplicates matching:
 * - same email address, OR
 * - same name AND company, OR
 * - pasted text that mentions an existing person's name + company (or email).
 */
export function findDuplicateContacts(
  db: DatabaseSync,
  {
    name = "",
    company = "",
    email = "",
    text = "",
    excludeId,
  }: {
    name?: string;
    company?: string;
    email?: string;
    text?: string;
    excludeId?: number;
  },
): DuplicateMatch[] {
  const normName = normalize(name);
  const normCompany = normalize(company);
  const normEmail = normalize(email);
  const normText = text.trim();

  const matches: DuplicateMatch[] = [];
  for (const row of buildTrackerRows(db)) {
    if (excludeId !== undefined && row.id === excludeId) continue;

    const rowName = normalize(row.name);
    const rowCompany = normalize(row.company);
    const rowEmail = normalize(row.email);

    let reason: DuplicateMatch["reason"] | null = null;
    if (normEmail && rowEmail && normEmail === rowEmail) {
      reason = "same_email";
    } else if (normName && normCompany && rowName && rowCompany && normName === rowName && normCompany === rowCompany) {
      reason = "same_name_and_company";
    } else if (normText) {
      if (rowEmail && normText.toLowerCase().includes(rowEmail)) {
        reason = "same_email";
      } else if (rowName && rowCompany && containsWholePhrase(normText, row.name) && containsWholePhrase(normText, row.company)) {
        reason = "same_name_and_company";
      }
    }

    if (reason) {
      matches.push({
        id: row.id,
        name: row.name,
        company: row.company,
        email: row.email,
        stage: row.stage,
        lastContactAt: row.lastContactAt,
        doNotContact: row.doNotContact,
        reason,
      });
    }
  }
  return matches;
}

/** Reads a full prospect page for the Tracker: details, source text, messages, history, and duplicate warnings. */
export function readTrackerDetail(db: DatabaseSync, prospectId: number): TrackerDetail | null {
  const prospect = readProspect(db, prospectId);
  if (!prospect) return null;
  const events = readProspectEvents(db, prospectId);
  const stage = deriveStage(events);
  const channel: Channel | null = events[0]?.channel ?? prospect.drafts[0]?.channel ?? null;
  const lastContactAt = events[0]?.createdAt ?? null;
  const duplicates = findDuplicateContacts(db, {
    name: prospect.name,
    company: prospect.company,
    email: prospect.email,
    excludeId: prospect.id,
  });
  return {
    ...prospect,
    stage,
    channel,
    lastContactAt,
    events,
    followUp: readFollowUp(db, prospectId),
    notes: readNotes(db, prospectId),
    outreach: readOutreach(db, prospectId),
    duplicates,
  };
}

/** Records a dated, reversible stage event for a prospect with an optional note. */
export function recordStageEvent(
  db: DatabaseSync,
  prospectId: number,
  {
    kind,
    note = "",
    channel,
    createdAt,
  }: { kind: EventKind; note?: string; channel?: Channel; createdAt?: string },
): TrackerEvent | null {
  return transaction(db, () => {
    const exists = db.prepare("SELECT 1 FROM prospects WHERE id = ?").get(prospectId);
    if (!exists) return null;

    const latestEvent = db
      .prepare("SELECT channel FROM events WHERE prospect_id = ? ORDER BY id DESC LIMIT 1")
      .get(prospectId) as { channel: Channel } | undefined;
    const latestDraft = db
      .prepare("SELECT channel FROM drafts WHERE prospect_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1")
      .get(prospectId) as { channel: Channel } | undefined;
    const resolvedChannel: Channel = channel ?? latestEvent?.channel ?? latestDraft?.channel ?? "email";
    const stamp = createdAt ?? new Date().toISOString();
    const cleanNote = note.trim();

    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO events (prospect_id, kind, channel, note, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(prospectId, kind, resolvedChannel, cleanNote, stamp);

    const id = Number(lastInsertRowid);
    return {
      id,
      prospectId,
      draftId: null,
      kind,
      draftKind: "first",
      channel: resolvedChannel,
      note: cleanNote,
      createdAt: stamp,
      finalSubject: "",
      finalBody: "",
    };
  });
}

/** Reverses any saved stage event by deleting it and syncing draft sent_at if needed. */
export function undoStageEvent(db: DatabaseSync, eventId: number): { prospectId: number } | null {
  return transaction(db, () => {
    const row = db
      .prepare("SELECT prospect_id AS prospectId, draft_id AS draftId, kind FROM events WHERE id = ?")
      .get(eventId) as { prospectId: number; draftId: number | null; kind: EventKind } | undefined;
    if (!row) return null;

    db.prepare("DELETE FROM events WHERE id = ?").run(eventId);
    if (row.kind === "sent" && row.draftId !== null) {
      const stillSent = db
        .prepare("SELECT 1 FROM events WHERE draft_id = ? AND kind = 'sent' LIMIT 1")
        .get(row.draftId);
      if (!stillSent) {
        db.prepare("UPDATE drafts SET sent_at = NULL WHERE id = ?").run(row.draftId);
      }
    }
    return { prospectId: Number(row.prospectId) };
  });
}

/** Updates a prospect's Do not contact flag. */
export function setDoNotContact(db: DatabaseSync, prospectId: number, doNotContact: boolean): boolean {
  const { changes } = db
    .prepare("UPDATE prospects SET do_not_contact = ? WHERE id = ?")
    .run(doNotContact ? 1 : 0, prospectId);
  return changes > 0;
}

/** Returns true if a prospect is marked Do not contact. */
export function isDoNotContact(db: DatabaseSync, prospectId: number): boolean {
  const row = db.prepare("SELECT do_not_contact AS dnc FROM prospects WHERE id = ?").get(prospectId) as
    | { dnc: number }
    | undefined;
  return row?.dnc === 1;
}

/** Returns true if a draft belongs to a prospect marked Do not contact. */
export function isDraftDoNotContact(db: DatabaseSync, draftId: number): boolean {
  const row = db
    .prepare(
      `SELECT p.do_not_contact AS dnc
       FROM drafts d JOIN prospects p ON p.id = d.prospect_id
       WHERE d.id = ?`,
    )
    .get(draftId) as { dnc: number } | undefined;
  return row?.dnc === 1;
}
