// Tests for Spec 13: Send handoff (Gmail URL encoding & fallback, prospect email, Did you send it, monthly LinkedIn notes).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "../server/app.ts";
import { PORT } from "../server/config.ts";
import { openDatabase } from "../server/db.ts";
import { readLinkedinNoteUsage, saveWritten } from "../server/drafts.ts";
import {
  buildGmailComposeUrl,
  DEFAULT_LINKEDIN_MONTHLY_LIMIT,
  GMAIL_COMPOSE_BASE,
  type LinkedinNoteUsage,
  MAX_GMAIL_URL_LENGTH,
} from "../server/handoff.ts";
import { saveFound } from "../server/prospects.ts";
import type { Prospect } from "../server/prospectTypes.ts";
import type { TrialSummary } from "../server/trialTypes.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-s13-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
  for (const level of ["log", "error"] as const) {
    mock.method(console, level, () => {});
  }
});
afterEach(() => mock.restoreAll());

let count = 0;
function makeApp() {
  const file = path.join(dir, String(++count), "test.db");
  const db = openDatabase(file);
  const claude = new Anthropic({ apiKey: "sk-ant-test", maxRetries: 0 });
  const app = createApp(db, claude);
  const req = (method: string, url: string, body?: unknown) =>
    app.request(url, {
      method,
      headers: {
        host: `localhost:${PORT}`,
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  return { db, app, req };
}

test("Gmail compose URL preserves line breaks, emoji, and symbols intact", () => {
  const to = "ana+coffee@example.com";
  const subject = "Quick chat? ☕ — Q&A + 100% #notes";
  const body = "Hey Ana 👋,\r\n\r\nLoved your talk on A&B testing (50% faster?!) — especially the \"zero-copy\" trick.\n\nFree for 15 mins next week? 🎉";

  const { url, tooLong } = buildGmailComposeUrl({ to, subject, body });
  assert.equal(tooLong, false);
  assert.ok(url.startsWith(GMAIL_COMPOSE_BASE));

  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("view"), "cm");
  assert.equal(parsed.searchParams.get("fs"), "1");
  assert.equal(parsed.searchParams.get("to"), to);
  assert.equal(parsed.searchParams.get("su"), subject);
  assert.equal(parsed.searchParams.get("body"), body.replace(/\r\n/g, "\n"));
});

test("Gmail compose URL falls back cleanly without body when message is too long for a link", () => {
  const to = "maya@example.com";
  const subject = "Following up on your systems paper";
  const longBody = "Paragraph about distributed storage systems & consensus. ".repeat(60);

  const { url, tooLong } = buildGmailComposeUrl({ to, subject, body: longBody });
  assert.equal(tooLong, true);
  assert.ok(url.length <= MAX_GMAIL_URL_LENGTH);

  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("to"), to);
  assert.equal(parsed.searchParams.get("su"), subject);
  assert.equal(parsed.searchParams.get("body"), null);
});

test("optional prospect email saves, validates, survives other detail edits, and clears cleanly", async () => {
  const { db, req } = makeApp();
  try {
    const id = saveFound(
      db,
      { person: { name: "Ana Ruiz", role: "Staff Engineer", company: "North" }, angles: [] },
      "Ana Ruiz, Staff Engineer at North",
    )!;

    const initial = (await (await req("GET", `/api/prospects/${id}`)).json()) as Prospect;
    assert.equal(initial.email, "");

    assert.equal((await req("PUT", `/api/prospects/${id}/email`, { email: "not-an-email" })).status, 400);
    assert.equal((await req("PUT", `/api/prospects/${id}/email`, { email: "ana@north.dev" })).status, 204);

    // Updating name/role/company/sourceUrl without sending email preserves the saved email.
    assert.equal(
      (
        await req("PUT", `/api/prospects/${id}`, {
          name: "Ana Ruiz",
          role: "Principal Engineer",
          company: "North",
          sourceUrl: "https://north.dev/ana",
        })
      ).status,
      204,
    );
    const afterDetails = (await (await req("GET", `/api/prospects/${id}`)).json()) as Prospect;
    assert.equal(afterDetails.email, "ana@north.dev");
    assert.equal(afterDetails.role, "Principal Engineer");

    // Clearing email works cleanly.
    assert.equal((await req("PUT", `/api/prospects/${id}/email`, { email: "" })).status, 204);
    const cleared = (await (await req("GET", `/api/prospects/${id}`)).json()) as Prospect;
    assert.equal(cleared.email, "");
  } finally {
    db.close();
  }
});

test("handoff prompts for confirmation, never marks sent automatically, and supports Yes, Not yet, and Discard", async () => {
  const { db, req } = makeApp();
  try {
    const prospectId = saveFound(
      db,
      { person: { name: "Sam Patel", role: "PM", company: "Helios" }, angles: [] },
      "Sam Patel, PM at Helios",
    )!;
    saveWritten(db, prospectId, null, "email", {
      subject: "Quick chat about Helios?",
      body: "Hey Sam, loved your launch note. Up for a 15-min chat?",
      kept: { subject: false, parts: [] },
      instruction: "",
      stopped: false,
    });
    saveWritten(db, prospectId, null, "linkedin_note", {
      subject: "",
      body: "Hi Sam — loved your Helios launch note, would love to connect!",
      kept: { subject: false, parts: [] },
      instruction: "",
      stopped: false,
    });

    const prospect = (await (await req("GET", `/api/prospects/${prospectId}`)).json()) as Prospect;
    const emailDraft = prospect.drafts.find((d) => d.channel === "email")!;
    const noteDraft = prospect.drafts.find((d) => d.channel === "linkedin_note")!;

    // Handing off to Gmail sets handedOffAt/Via, but leaves draft unsent and intact.
    const handoffRes = await req("POST", `/api/drafts/${emailDraft.id}/handoff`, { via: "gmail" });
    assert.equal(handoffRes.status, 200);
    const handedOff = (await handoffRes.json()) as Prospect["drafts"][number];
    assert.ok(handedOff.handedOffAt);
    assert.equal(handedOff.handedOffVia, "gmail");
    assert.equal(handedOff.sent, null);

    // Nothing is marked sent in trial summary yet.
    const trialBefore = (await (await req("GET", "/api/trial")).json()) as TrialSummary;
    assert.equal(trialBefore.sentCount, 0);

    // "Not yet" clears the prompt and keeps the draft intact.
    const dismissRes = await req("POST", `/api/drafts/${emailDraft.id}/handoff/dismiss`);
    assert.equal(dismissRes.status, 200);
    const dismissed = (await dismissRes.json()) as Prospect["drafts"][number];
    assert.equal(dismissed.handedOffAt, null);
    assert.equal(dismissed.handedOffVia, "");
    assert.equal(dismissed.body, emailDraft.body);
    assert.equal(dismissed.sent, null);

    // Hand off again, then choose "Yes" -> marks sent and clears pending handoff prompt.
    await req("POST", `/api/drafts/${emailDraft.id}/handoff`, { via: "gmail" });
    const sentRes = await req("POST", `/api/drafts/${emailDraft.id}/sent`, {
      subject: emailDraft.subject,
      body: emailDraft.body,
      extraSeconds: 20,
    });
    assert.equal(sentRes.status, 200);

    const afterYes = (await (await req("GET", `/api/prospects/${prospectId}`)).json()) as Prospect;
    const confirmedEmail = afterYes.drafts.find((d) => d.id === emailDraft.id)!;
    assert.equal(confirmedEmail.handedOffAt, null);
    assert.ok(confirmedEmail.sent);

    // Hand off LinkedIn note, then choose "Discard" -> deletes draft without marking sent or counting it.
    await req("POST", `/api/drafts/${noteDraft.id}/handoff`, { via: "linkedin" });
    assert.equal((await req("DELETE", `/api/drafts/${noteDraft.id}`)).status, 204);

    const afterDiscard = (await (await req("GET", `/api/prospects/${prospectId}`)).json()) as Prospect;
    assert.equal(afterDiscard.drafts.some((d) => d.id === noteDraft.id), false);
    const usage = (await (await req("GET", "/api/linkedin-notes")).json()) as LinkedinNoteUsage;
    assert.equal(usage.used, 0);
  } finally {
    db.close();
  }
});

test("monthly LinkedIn note count has an adjustable limit of 5, counts only confirmed sends, and resets each month", async () => {
  const { db, req } = makeApp();
  try {
    const initial = (await (await req("GET", "/api/linkedin-notes")).json()) as LinkedinNoteUsage;
    assert.equal(initial.used, 0);
    assert.equal(initial.limit, DEFAULT_LINKEDIN_MONTHLY_LIMIT);

    // Limit is adjustable and validated.
    assert.equal((await req("PUT", "/api/linkedin-notes/limit", { limit: -1 })).status, 400);
    assert.equal((await req("PUT", "/api/linkedin-notes/limit", { limit: 101 })).status, 400);
    const updatedRes = await req("PUT", "/api/linkedin-notes/limit", { limit: 8 });
    assert.equal(updatedRes.status, 200);
    assert.equal(((await updatedRes.json()) as LinkedinNoteUsage).limit, 8);

    const prospectId = saveFound(
      db,
      { person: { name: "Lee Chen", role: "Researcher", company: "Lab" }, angles: [] },
      "Lee Chen, Researcher at Lab",
    )!;
    saveWritten(db, prospectId, null, "linkedin_note", {
      subject: "",
      body: "Hi Lee — enjoyed your preprint, would love to connect.",
      kept: { subject: false, parts: [] },
      instruction: "",
      stopped: false,
    });
    saveWritten(db, prospectId, null, "linkedin_message", {
      subject: "",
      body: "Hey Lee — quick follow-up question on your benchmark.",
      kept: { subject: false, parts: [] },
      instruction: "",
      stopped: false,
    });

    const prospect = (await (await req("GET", `/api/prospects/${prospectId}`)).json()) as Prospect;
    const note = prospect.drafts.find((d) => d.channel === "linkedin_note")!;
    const dm = prospect.drafts.find((d) => d.channel === "linkedin_message")!;

    // Copying/handing off a LinkedIn note does NOT change the count.
    await req("POST", `/api/drafts/${note.id}/handoff`, { via: "linkedin" });
    assert.equal(((await (await req("GET", "/api/linkedin-notes")).json()) as LinkedinNoteUsage).used, 0);

    // Sending a LinkedIn message (DM) does NOT count against connection notes.
    await req("POST", `/api/drafts/${dm.id}/sent`, { subject: "", body: dm.body });
    assert.equal(((await (await req("GET", "/api/linkedin-notes")).json()) as LinkedinNoteUsage).used, 0);

    // Confirming "Yes" on the LinkedIn note increments the current month's count to 1.
    await req("POST", `/api/drafts/${note.id}/sent`, { subject: "", body: note.body });
    const afterSend = (await (await req("GET", "/api/linkedin-notes")).json()) as LinkedinNoteUsage;
    assert.equal(afterSend.used, 1);
    assert.equal(afterSend.limit, 8);

    // Next month automatically resets the count to 0 while keeping the adjustable limit.
    const now = new Date();
    const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const rolledOver = readLinkedinNoteUsage(db, nextMonth);
    assert.equal(rolledOver.used, 0);
    assert.equal(rolledOver.limit, 8);
    assert.notEqual(rolledOver.month, afterSend.month);
  } finally {
    db.close();
  }
});
