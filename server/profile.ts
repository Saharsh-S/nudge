import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { CHANNEL_LABELS, CHANNELS, type Channel } from "./channels.ts";
import {
  confidence,
  isUsed,
  MIN_CHANNEL_SAMPLES,
  type Profile,
  type ProfileState,
  SECTION_LABELS,
  SECTIONS,
  type Trait,
} from "./profileTypes.ts";
import { containsQuote } from "./quotes.ts";

export type SampleRow = { id: number; channel: Channel; text: string };
export type FoundTrait = Pick<Trait, "section" | "channel" | "text" | "evidence">;

export const readSamples = (db: DatabaseSync) =>
  db.prepare("SELECT id, channel, text FROM samples ORDER BY id").all() as SampleRow[];

/** Keeps only what the samples really show. Whatever Claude claims, a trait without a true quote is dropped. */
export function verifyTraits(found: FoundTrait[], samples: SampleRow[]): Trait[] {
  const traits: Trait[] = [];
  for (const { section, channel, text, evidence } of found) {
    const relevant = samples.filter((sample) => channel === null || sample.channel === channel);
    if (channel !== null && relevant.length < MIN_CHANNEL_SAMPLES) continue;
    const verified = new Map<number, string>();
    for (const { sampleId, quote } of evidence) {
      const sample = relevant.find(({ id }) => id === sampleId);
      if (sample && !verified.has(sampleId) && containsQuote(sample.text, quote)) {
        verified.set(sampleId, quote.trim());
      }
    }
    if (!text.trim() || verified.size === 0) continue;
    traits.push({
      id: randomUUID(),
      section,
      channel,
      text: text.trim(),
      evidence: [...verified].map(([sampleId, quote]) => ({ sampleId, quote })),
      outOf: relevant.length,
      status: "pending",
    });
  }
  return traits;
}

type Row = { id: number; status: string; traits: string; created_at: string; approved_at: string | null };
const toProfile = (row: Row): Profile => ({
  id: row.id,
  traits: JSON.parse(row.traits) as Trait[],
  createdAt: row.created_at,
  approvedAt: row.approved_at,
});

function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function current(db: DatabaseSync, status: "draft" | "active"): Profile | null {
  const row = db.prepare("SELECT * FROM profiles WHERE status = ?").get(status) as Row | undefined;
  return row ? toProfile(row) : null;
}

export function readState(db: DatabaseSync): ProfileState {
  const archived = db
    .prepare("SELECT * FROM profiles WHERE status = 'archived' ORDER BY approved_at DESC, id DESC")
    .all() as Row[];
  return {
    draft: current(db, "draft"),
    active: current(db, "active"),
    archived: archived.map(toProfile).map(({ id, approvedAt, traits }) => ({
      id,
      approvedAt,
      used: traits.filter(isUsed).length,
    })),
  };
}

/** Everything the user has already decided, from the newest profile. */
export function readDecisions(db: DatabaseSync): Trait[] {
  const latest = current(db, "draft") ?? current(db, "active");
  return latest?.traits.filter((trait) => trait.status !== "pending") ?? [];
}

/** Saves a new version for review. The active profile isn't touched, and past decisions are carried over. */
export function saveDraft(db: DatabaseSync, found: FoundTrait[]): boolean {
  return transaction(db, () => {
    const decided = readDecisions(db);
    const key = (trait: Trait) => `${trait.channel}|${trait.text.toLowerCase()}`;
    const known = new Set(decided.map(key));
    // Checked against the samples as they are now, in case one changed during the analysis.
    const fresh = verifyTraits(found, readSamples(db)).filter((trait) => !known.has(key(trait)));
    if (fresh.length === 0 && decided.length === 0) return false;
    db.prepare("DELETE FROM profiles WHERE status = 'draft'").run();
    db.prepare("INSERT INTO profiles (status, traits) VALUES ('draft', ?)").run(
      JSON.stringify([...decided, ...fresh]),
    );
    return true;
  });
}

export type Decision = { status: "pending" | "confirmed" | "rejected" } | { text: string };

export function decide(db: DatabaseSync, profileId: number, traitId: string, decision: Decision): boolean {
  return transaction(db, () => {
    const row = db
      .prepare("SELECT * FROM profiles WHERE id = ? AND status <> 'archived'")
      .get(profileId) as Row | undefined;
    const profile = row && toProfile(row);
    const trait = profile?.traits.find(({ id }) => id === traitId);
    if (!profile || !trait) return false;
    if ("text" in decision) {
      trait.status = trait.text === decision.text && trait.status !== "edited" ? "confirmed" : "edited";
      trait.text = decision.text;
    } else trait.status = decision.status;
    db.prepare("UPDATE profiles SET traits = ? WHERE id = ?").run(JSON.stringify(profile.traits), profileId);
    return true;
  });
}

/** Makes a draft or an old version the one in use, and keeps the previous one as a saved version. */
export function activate(db: DatabaseSync, profileId: number, from: "draft" | "archived"): boolean {
  return transaction(db, () => {
    const row = db.prepare("SELECT * FROM profiles WHERE id = ? AND status = ?").get(profileId, from) as
      | Row
      | undefined;
    if (!row || !toProfile(row).traits.some(isUsed)) return false;
    db.prepare("UPDATE profiles SET status = 'archived' WHERE status = 'active'").run();
    db.prepare("UPDATE profiles SET status = 'active', approved_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      profileId,
    );
    return true;
  });
}

/** When a sample is edited or deleted, its old words must not live on as examples in a profile. */
export function removeStaleEvidence(db: DatabaseSync): void {
  const samples = new Map(readSamples(db).map(({ id, text }) => [id, text]));
  for (const row of db.prepare("SELECT * FROM profiles").all() as Row[]) {
    const traits = toProfile(row).traits.map((trait) => ({
      ...trait,
      evidence: trait.evidence.filter(({ sampleId, quote }) => containsQuote(samples.get(sampleId) ?? "", quote)),
    }));
    const json = JSON.stringify(traits);
    if (json !== row.traits) db.prepare("UPDATE profiles SET traits = ? WHERE id = ?").run(json, row.id);
  }
}

export function toMarkdown(profile: Profile): string {
  const lines = ["# My voice profile", "", `Approved: ${profile.approvedAt?.slice(0, 10) ?? "not yet"}`];
  const list = (title: string, traits: Trait[]) => {
    if (traits.length === 0) return;
    lines.push("", `## ${title}`);
    for (const trait of traits) {
      const example = trait.evidence[0]?.quote.replace(/\s+/g, " ");
      lines.push(
        "",
        `- ${trait.text.replace(/\s+/g, " ")}`,
        example
          ? `  - Example: "${example}" (${trait.evidence.length} of ${trait.outOf} samples, ${confidence(trait)} confidence)`
          : "  - Example no longer available",
      );
    }
  };
  const used = profile.traits.filter(isUsed);
  for (const section of SECTIONS) {
    list(SECTION_LABELS[section], used.filter((trait) => trait.channel === null && trait.section === section));
  }
  for (const channel of CHANNELS) {
    list(`Only for: ${CHANNEL_LABELS[channel]}`, used.filter((trait) => trait.channel === channel));
  }
  return `${lines.join("\n")}\n`;
}
