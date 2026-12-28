import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./db.ts";
import { readDrafts } from "./drafts.ts";
import type { Angle, Person, Prospect, ProspectSummary } from "./prospectTypes.ts";
import { containsQuote } from "./quotes.ts";
import { readFindings, readResearch } from "./research.ts";

export type FoundAngle = { point: string; why: string; quote: string; aboutMeQuote: string };
export type Found = { person: Person; angles: FoundAngle[] };

const MAX_ANGLES = 3;
const MIN_QUOTE_LENGTH = 8;

/** Drops anything the text doesn't really say. Claude's word is never enough. */
export function verifyFound({ person, angles }: Found, source: string, aboutMe: string): Found {
  const real = (value: string) => (containsQuote(source, value) ? value.trim() : "");
  const checked = { name: real(person.name), role: real(person.role), company: real(person.company) };
  // A name and job title alone is no reason to write to someone.
  const title = [
    `${checked.role} at ${checked.company}`,
    `${checked.name} ${checked.role} ${checked.company}`,
  ];
  return {
    person: checked,
    angles: angles
      .filter(
        ({ point, quote, aboutMeQuote }) =>
          point.trim() !== "" &&
          quote.trim().length >= MIN_QUOTE_LENGTH &&
          containsQuote(source, quote) &&
          !title.some((words) => containsQuote(words, quote)) &&
          // Shared background needs proof on both sides.
          (aboutMeQuote.trim() === "" || containsQuote(aboutMe, aboutMeQuote)),
      )
      .slice(0, MAX_ANGLES),
  };
}

/** Saves a person with their suggestions. With an id, it updates that person and keeps what the user wrote. */
export function saveFound(
  db: DatabaseSync,
  { person, angles }: Found,
  source: string,
  existing?: number,
): number | null {
  return transaction(db, () => {
    let id = existing;
    if (id === undefined) {
      id = Number(
        db
          .prepare("INSERT INTO prospects (name, role, company, source_text) VALUES (?, ?, ?, ?)")
          .run(person.name, person.role, person.company, source).lastInsertRowid,
      );
    } else {
      const { changes } = db
        .prepare(
          `UPDATE prospects SET prep = 'ready', prep_problem = '', source_text = ?, name = iif(name = '', ?, name),
           role = iif(role = '', ?, role), company = iif(company = '', ?, company) WHERE id = ?`,
        )
        .run(source, person.name, person.role, person.company, id);
      if (changes === 0) return null; // Deleted while Claude was working.
      db.prepare("DELETE FROM angles WHERE prospect_id = ? AND origin = 'ai'").run(id);
    }
    const insert = db.prepare(
      "INSERT INTO angles (prospect_id, origin, point, why, quote) VALUES (?, 'ai', ?, ?, ?)",
    );
    for (const { point, why, quote } of angles) insert.run(id, point.trim(), why.trim(), quote.trim());
    return id;
  });
}

export function readProspect(db: DatabaseSync, id: number): Prospect | null {
  const row = db
    .prepare(
      `SELECT id, name, role, company, email, do_not_contact AS doNotContact, prep,
              source_text AS sourceText, source_url AS sourceUrl
       FROM prospects WHERE id = ?`,
    )
    .get(id) as (Omit<Prospect, "angles" | "drafts" | "findings" | "research" | "doNotContact"> & { doNotContact: number }) | undefined;
  if (!row) return null;
  const angles = db
    .prepare("SELECT id, origin, point, why, quote, chosen FROM angles WHERE prospect_id = ? ORDER BY id")
    .all(id) as (Omit<Angle, "chosen"> & { chosen: number })[];
  return {
    ...row,
    doNotContact: row.doNotContact === 1,
    angles: angles.map((angle) => ({ ...angle, chosen: angle.chosen === 1 })),
    drafts: readDrafts(db, id),
    findings: readFindings(db, id),
    research: readResearch(db, id),
  };
}

export function recentProspects(db: DatabaseSync): ProspectSummary[] {
  const rows = db
    .prepare(
      `SELECT id, name, role, company, do_not_contact AS doNotContact,
         EXISTS (SELECT 1 FROM angles WHERE prospect_id = prospects.id AND chosen = 1) AS chosen
       FROM prospects ORDER BY id DESC LIMIT 20`,
    )
    .all() as (Omit<ProspectSummary, "chosen" | "doNotContact"> & { chosen: number; doNotContact: number })[];
  return rows.map((row) => ({ ...row, chosen: row.chosen === 1, doNotContact: row.doNotContact === 1 }));
}

export function chooseAngle(db: DatabaseSync, prospectId: number, angleId: number): boolean {
  return transaction(db, () => {
    if (!db.prepare("SELECT 1 FROM angles WHERE id = ? AND prospect_id = ?").get(angleId, prospectId)) return false;
    db.prepare("UPDATE angles SET chosen = 0 WHERE prospect_id = ? AND chosen = 1").run(prospectId);
    db.prepare("UPDATE angles SET chosen = 1 WHERE id = ?").run(angleId);
    return true;
  });
}

/** Saves the user's own reason and chooses it. */
export function addOwnAngle(db: DatabaseSync, prospectId: number, point: string): boolean {
  if (!db.prepare("SELECT 1 FROM prospects WHERE id = ?").get(prospectId)) return false;
  const { lastInsertRowid } = db
    .prepare("INSERT INTO angles (prospect_id, origin, point) VALUES (?, 'user', ?)")
    .run(prospectId, point);
  return chooseAngle(db, prospectId, Number(lastInsertRowid));
}

/** Kept for the daily queue, so the blob doesn't ask about them straight away. */
const isSavedForLater = (db: DatabaseSync, id: number): boolean =>
  db.prepare("SELECT 1 FROM prospects WHERE id = ? AND saved_for_later = 1").get(id) !== undefined;

/** The newest person, if they have suggestions the user hasn't picked from. */
export function waitingForChoice(db: DatabaseSync): string | null {
  const [latest] = recentProspects(db);
  if (!latest || latest.chosen || latest.doNotContact || isSavedForLater(db, latest.id)) return null;
  const any = db.prepare("SELECT 1 FROM angles WHERE prospect_id = ?").get(latest.id);
  return any ? latest.name : null;
}
