import type { DatabaseSync } from "node:sqlite";
import type { Channel } from "./channels.ts";
import { transaction } from "./db.ts";
import type { AvoidRule } from "./draftChecks.ts";
import type { Section } from "./profileTypes.ts";
import { containsQuote } from "./quotes.ts";
import { type Change, MIN_RULE_MESSAGES, type Rule, type RuleExample, type RuleState, type RuleStatus } from "./ruleTypes.ts";

export type FoundRule = {
  section: Section;
  channel: Channel | null;
  text: string;
  /** A rule that already says this, if Claude recognizes one. */
  sameAs: number | null;
  examples: { eventId: number; before: string; after: string }[];
};

const MAX_CHANGES = 40;
const words = (text: string): string[] => text.toLowerCase().replace(/[‘’']/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];
const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** Compares the first complete draft Claude wrote with what was sent. Messages sent unchanged are left out. */
export function readChanges(db: DatabaseSync, limit = MAX_CHANGES): Change[] {
  const rows = db
    .prepare(
      `SELECT e.id AS eventId, p.name, e.channel, e.final_subject AS sentSubject, e.final_body AS sentBody,
              v.subject AS firstSubject, v.body AS firstBody
       FROM events e
       JOIN prospects p ON p.id = e.prospect_id
       JOIN draft_versions v ON v.id = (
         SELECT id FROM draft_versions WHERE draft_id = e.draft_id AND author = 'ai' ORDER BY stopped, id LIMIT 1
       )
       WHERE e.kind = 'sent' AND e.final_body <> '' ORDER BY e.id DESC`,
    )
    .all() as {
    eventId: number;
    name: string;
    channel: Channel;
    sentSubject: string;
    sentBody: string;
    firstSubject: string;
    firstBody: string;
  }[];
  const full = (subject: string, body: string) => (subject.trim() ? `Subject: ${subject.trim()}\n\n${body}` : body);
  return rows
    .map(({ eventId, name, channel, sentSubject, sentBody, firstSubject, firstBody }) => ({
      eventId: Number(eventId),
      name,
      channel,
      first: full(firstSubject, firstBody),
      sent: full(sentSubject, sentBody),
    }))
    .filter(({ first, sent }) => squash(first) !== squash(sent))
    .slice(0, limit);
}

export function readRules(db: DatabaseSync): Rule[] {
  const examples = db
    .prepare(
      `SELECT x.rule_id AS ruleId, x.event_id AS eventId, p.name, e.channel, x.before, x.after
       FROM rule_examples x JOIN events e ON e.id = x.event_id JOIN prospects p ON p.id = e.prospect_id ORDER BY x.id`,
    )
    .all() as (RuleExample & { ruleId: number })[];
  const rules = db.prepare("SELECT id, section, channel, text, status FROM rules ORDER BY id DESC").all() as Omit<Rule, "examples">[];
  return rules.map((rule) => ({
    ...rule,
    examples: examples.filter(({ ruleId }) => ruleId === rule.id).map(({ ruleId: _, ...example }) => example),
  }));
}

const lastLook = (db: DatabaseSync) =>
  Number(db.prepare("SELECT value FROM app_info WHERE key = 'edits_seen'").get()?.value ?? 0);

/** Remembers that everything up to `eventId` has been looked at. */
export function markSeen(db: DatabaseSync, eventId: number): void {
  db.prepare("INSERT INTO app_info VALUES ('edits_seen', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(
    String(Math.max(eventId, lastLook(db))),
  );
}

export function readRuleState(db: DatabaseSync): RuleState {
  const changes = readChanges(db);
  const seen = lastLook(db);
  return { rules: readRules(db), changes, fresh: changes.filter(({ eventId }) => eventId > seen).length };
}

/** Whether there's something about the user's edits worth their attention. */
export const editsWaiting = (db: DatabaseSync): boolean =>
  db.prepare("SELECT 1 FROM rules WHERE status = 'proposed'").get() !== undefined ||
  readChanges(db).filter(({ eventId }) => eventId > lastLook(db)).length >= MIN_RULE_MESSAGES;

/** How much two edits have in common, from 0 to 1. */
function alike(a: { before: string; after: string }, b: { before: string; after: string }): number {
  const tag = ({ before, after }: typeof a) =>
    new Set([...words(before).map((word) => `-${word}`), ...words(after).map((word) => `+${word}`)]);
  const [x, y] = [tag(a), tag(b)];
  const shared = [...x].filter((word) => y.has(word)).length;
  const all = x.size + y.size - shared;
  return all === 0 ? 0 : shared / all;
}

/**
 * Keeps only rules the edits really show. Whatever Claude claims, each needs true examples from enough
 * different messages, and must not name anyone or repeat a rule the user already has or turned down.
 */
export function verifyRules(found: FoundRule[], changes: Change[], known: Rule[]): FoundRule[] {
  const byEvent = new Map(changes.map((change) => [change.eventId, change]));
  const kept: FoundRule[] = [];
  const sameText = (a: string, b: string) => words(a).join(" ") === words(b).join(" ");
  for (const rule of found) {
    const text = squash(rule.text);
    if (!text || (rule.sameAs !== null && known.some(({ id }) => id === rule.sameAs))) continue;
    const examples = new Map<number, FoundRule["examples"][number]>();
    for (const { eventId, ...quotes } of rule.examples) {
      const change = byEvent.get(eventId);
      const before = quotes.before.trim();
      const after = quotes.after.trim();
      if (!change || examples.has(eventId) || (!before && !after)) continue;
      if (rule.channel !== null && change.channel !== rule.channel) continue;
      // The old words must be gone, and the new ones must really be new.
      if (before && (!containsQuote(change.first, before) || containsQuote(change.sent, before))) continue;
      if (after && (!containsQuote(change.sent, after) || containsQuote(change.first, after))) continue;
      examples.set(eventId, { eventId, before, after });
    }
    const list = [...examples.values()];
    if (list.length < MIN_RULE_MESSAGES) continue;
    // A rule about a person is a fact, not a style.
    // Capitals matter, so that someone called Will doesn't rule out the word "will".
    const spoken: string[] = text.match(/[\p{L}\p{N}]+/gu) ?? [];
    const names = list.flatMap(({ eventId }) => byEvent.get(eventId)!.name.match(/[\p{L}\p{N}]{2,}/gu) ?? []);
    if (names.some((name) => spoken.includes(name))) continue;
    const repeats = [...known, ...kept].some(
      (other) =>
        sameText(other.text, text) ||
        list.filter((one) => other.examples.some((example) => alike(one, example) >= 0.6)).length * 2 >= list.length,
    );
    if (!repeats) kept.push({ ...rule, text, examples: list });
  }
  return kept;
}

/** Saves suggestions for the user to decide on. Nothing is used until they do. */
export function saveRules(db: DatabaseSync, found: FoundRule[]): number {
  return transaction(db, () => {
    // Read again, because something may have been decided or deleted while Claude was looking.
    const fresh = verifyRules(found, readChanges(db), readRules(db));
    const addRule = db.prepare("INSERT INTO rules (section, channel, text, created_at) VALUES (?, ?, ?, ?)");
    const addExample = db.prepare("INSERT INTO rule_examples (rule_id, event_id, before, after) VALUES (?, ?, ?, ?)");
    for (const { section, channel, text, examples } of fresh) {
      const id = addRule.run(section, channel, text, new Date().toISOString()).lastInsertRowid;
      for (const { eventId, before, after } of examples) addExample.run(id, eventId, before, after);
    }
    return fresh.length;
  });
}

export type RuleUpdate = { status?: RuleStatus | undefined; text?: string | undefined; channel?: Channel | null | undefined };

export function updateRule(db: DatabaseSync, id: number, { status, text, channel }: RuleUpdate): boolean {
  return transaction(db, () => {
    if (!db.prepare("SELECT 1 FROM rules WHERE id = ?").get(id)) return false;
    if (status !== undefined) db.prepare("UPDATE rules SET status = ? WHERE id = ?").run(status, id);
    if (text !== undefined) db.prepare("UPDATE rules SET text = ? WHERE id = ?").run(text, id);
    if (channel !== undefined) db.prepare("UPDATE rules SET channel = ? WHERE id = ?").run(channel, id);
    return true;
  });
}

type ActiveRule = { section: Section; channel: Channel | null; text: string };
const activeRules = (db: DatabaseSync) =>
  db.prepare("SELECT section, channel, text FROM rules WHERE status = 'active' ORDER BY id").all() as ActiveRule[];

/** What new drafts for this channel must follow. */
export const rulesFor = (db: DatabaseSync, channel: Channel): string[] =>
  activeRules(db)
    .filter((rule) => rule.channel === null || rule.channel === channel)
    .map(({ text }) => text);

export const avoidRules = (db: DatabaseSync): AvoidRule[] =>
  activeRules(db)
    .filter(({ section }) => section === "avoid")
    .map(({ channel, text }) => ({ channel, text }));

/** Turns a sent message rated "Sounds like me" into a writing sample, once. */
export function saveAsSample(db: DatabaseSync, eventId: number): boolean {
  return transaction(db, () => {
    const event = db
      .prepare(
        `SELECT channel, final_body AS body, sample_id AS sampleId FROM events
         WHERE id = ? AND kind = 'sent' AND rating = 'sounds_like_me' AND trim(final_body) <> ''`,
      )
      .get(eventId);
    if (!event) return false;
    if (event.sampleId !== null) return true;
    const { lastInsertRowid } = db.prepare("INSERT INTO samples (channel, text) VALUES (?, ?)").run(event.channel!, String(event.body).trim());
    db.prepare("UPDATE events SET sample_id = ? WHERE id = ?").run(lastInsertRowid, eventId);
    return true;
  });
}
