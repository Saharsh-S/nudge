import type { DatabaseSync } from "node:sqlite";
import { BLOCKED_DOMAINS, type Spent, type WebResult } from "./ai/searchWeb.ts";
import { transaction } from "./db.ts";
import { MAX_SOURCE_LENGTH, type Person } from "./prospectTypes.ts";
import { containsQuote } from "./quotes.ts";
import { type Finding, MAX_SEARCHES, type Research } from "./researchTypes.ts";

const MAX_FINDINGS = 5;
const MIN_QUOTE = 20;
const MAX_QUOTE = 500;
const MAX_IDENTITY = 250;

type Checked = Omit<Finding, "id" | "status">;

/** Plain lowercase words, without accents or punctuation, so names can be compared. */
const words = (text: string) =>
  ` ${text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
/** Whole words only, so "Meta" isn't found in "metadata". */
const says = (text: string, phrase: string) => words(phrase).trim() !== "" && words(text).includes(words(phrase));

/** Leaves out what follows a name, such as "PhD" or "(they/them)". */
const plainName = (name: string) => name.split(/[,(|]/)[0]!.trim();
/** Empty if it doesn't tell two people apart. */
function plainCompany(company: string): string {
  const plain = company.replace(/[,.\s]+(inc|llc|ltd|limited|gmbh|corp|corporation|plc)\.?$/i, "").trim();
  return /^(self[- ]?employed|freelance(r)?|independent|consultant|stealth( startup)?|various)$/i.test(plain) ? "" : plain;
}

/** One spelling per page, without a #part. Empty unless it's a safe link that isn't blocked. */
function pageUrl(value: string): string {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (url.protocol !== "https:" || url.username || url.password) return "";
    if (BLOCKED_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))) return "";
    url.hash = "";
    return url.href;
  } catch {
    return "";
  }
}

/**
 * Keeps only what a page that was really opened says about someone with this name.
 * It's a sure match only if one passage has both their full name and their company. Claude's word is never enough.
 */
export function verifyFindings({ findings, pages, ages }: WebResult, person: Person): Checked[] {
  const opened = new Map(pages.map((page) => [pageUrl(page.url), page]));
  const age = new Map([...ages].map(([url, value]) => [pageUrl(url), value]));
  const name = plainName(person.name);
  const company = plainCompany(person.company);
  const checked: Checked[] = [];
  for (const { url: given, kind, quote, date, identityQuote, samePerson } of findings) {
    const url = pageUrl(given);
    const page = url ? opened.get(url) : undefined;
    const clean = quote.trim();
    if (!page || clean.length < MIN_QUOTE || clean.length > MAX_QUOTE || !containsQuote(page.text, clean)) continue;
    if (!says(`${page.title}\n${page.text}`, name)) continue;
    const identity = identityQuote.length <= MAX_IDENTITY && containsQuote(page.text, identityQuote) ? identityQuote.trim() : "";
    // Without their name, so "Ana Porto" doesn't count as someone at Porto.
    const rest = words(identity).replaceAll(words(name), " | ");
    const sure =
      samePerson === "yes" && name.includes(" ") && says(identity, name) && company !== "" && rest.includes(words(company));
    checked.push({
      kind,
      url,
      title: (page.title.replace(/\s+/g, " ").trim() || new URL(url).hostname).slice(0, 200),
      date: (containsQuote(page.text, date) ? date.trim() : (age.get(url) ?? "")).slice(0, 60),
      quote: clean,
      identityQuote: identity,
      sure,
    });
  }
  return checked.slice(0, MAX_FINDINGS);
}

/** Saves them to be looked at. Anything seen before isn't shown again. Returns how many are new. */
export function saveFindings(db: DatabaseSync, prospectId: number, findings: Checked[]): number {
  return transaction(db, () => {
    const insert = db.prepare(
      `INSERT OR IGNORE INTO findings (prospect_id, kind, url, title, date, quote, identity_quote, sure)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    return findings.reduce(
      (added, { kind, url, title, date, quote, identityQuote, sure }) =>
        added + Number(insert.run(prospectId, kind, url, title, date, quote, identityQuote, sure ? 1 : 0).changes),
      0,
    );
  });
}

/**
 * Counts the searches before they start, so stopping or closing the app can't hide them. Returns the run's id.
 * How many really ran isn't known until the end.
 */
export const startRun = (db: DatabaseSync, prospectId: number, searches: number): number =>
  Number(
    db.prepare("INSERT INTO research_runs (prospect_id, searches, dollars, finished) VALUES (?, ?, 0, 0)").run(prospectId, searches)
      .lastInsertRowid,
  );

export function finishRun(db: DatabaseSync, id: number, { searches, dollars }: Spent): void {
  db.prepare("UPDATE research_runs SET searches = ?, dollars = ?, finished = 1 WHERE id = ?").run(searches, dollars, id);
}

/** Keeps the searches counted, and adds what's known of the cost. */
export function stopRun(db: DatabaseSync, id: number, { dollars }: Spent): void {
  db.prepare("UPDATE research_runs SET dollars = ? WHERE id = ?").run(dollars, id);
}

export function readResearch(db: DatabaseSync, prospectId: number): Research {
  const row = db
    .prepare(
      `SELECT coalesce(sum(searches), 0) AS used, coalesce(sum(dollars), 0.0) AS dollars, coalesce(min(finished), 1) AS finished
       FROM research_runs WHERE prospect_id = ?`,
    )
    .get(prospectId)!;
  return { left: Math.max(0, MAX_SEARCHES - Number(row.used)), dollars: Number(row.dollars), stopped: row.finished === 0 };
}

export function readFindings(db: DatabaseSync, prospectId: number): Finding[] {
  const rows = db
    .prepare(
      `SELECT id, kind, url, title, date, quote, identity_quote AS identityQuote, sure, status
       FROM findings WHERE prospect_id = ? ORDER BY id`,
    )
    .all(prospectId) as (Omit<Finding, "sure"> & { sure: number })[];
  return rows.map((row) => ({ ...row, sure: row.sure === 1 }));
}

export type Approval = "ok" | "missing" | "unconfirmed" | "too_long";

/** Adds a finding to the person's source text. This is the only way one is ever used. */
export function approveFinding(db: DatabaseSync, id: number, confirmed: boolean): Approval {
  return transaction(db, () => {
    const row = db
      .prepare(
        `SELECT f.prospect_id AS prospectId, f.url, f.title, f.date, f.quote, f.sure, p.name, p.source_text AS source
         FROM findings f JOIN prospects p ON p.id = f.prospect_id WHERE f.id = ? AND f.status = 'waiting'`,
      )
      .get(id);
    if (!row) return "missing";
    if (row.sure === 0 && !confirmed) return "unconfirmed";
    const from = [row.title, row.date, row.url].filter(Boolean).join(", ");
    const source = `${row.source}\n\nAbout ${row.name}, from ${from}:\n${row.quote}`.trim();
    if (source.length > MAX_SOURCE_LENGTH) return "too_long";
    db.prepare("UPDATE prospects SET source_text = ? WHERE id = ?").run(source, row.prospectId!);
    db.prepare("UPDATE findings SET status = 'approved', sure = 1 WHERE id = ?").run(id);
    return "ok";
  });
}

export const rejectFinding = (db: DatabaseSync, id: number): boolean =>
  db.prepare("UPDATE findings SET status = 'rejected' WHERE id = ? AND status = 'waiting'").run(id).changes > 0;
