// Tests for Spec 14: Tracker list, stages from events, dated/reversible updates, search/filter, duplicates, and Do not contact.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "../server/app.ts";
import { PORT } from "../server/config.ts";
import { openDatabase } from "../server/db.ts";
import { saveWritten } from "../server/drafts.ts";
import type { NextStep } from "../server/nextStepTypes.ts";
import { addOwnAngle, saveFound } from "../server/prospects.ts";
import type { Prospect } from "../server/prospectTypes.ts";
import type { DuplicateMatch, TrackerDetail, TrackerEvent, TrackerRow } from "../server/trackerTypes.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-s14-"));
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

test("trial sent messages appear correctly in Tracker with stages, search, filter, and dated reversible updates", async () => {
  const { db, req } = makeApp();
  try {
    // Prospect 1: sent during Spec 11 trial flow.
    const anaId = saveFound(
      db,
      { person: { name: "Ana Ruiz", role: "Staff Engineer", company: "North" }, angles: [] },
      "Ana Ruiz is a Staff Engineer at North working on storage.",
    )!;
    saveWritten(db, anaId, null, "email", {
      subject: "Quick storage chat?",
      body: "Hey Ana, loved your talk on compaction. Free for 15 mins?",
      kept: { subject: false, parts: [] },
      instruction: "",
      stopped: false,
    });
    const anaProspect = (await (await req("GET", `/api/prospects/${anaId}`)).json()) as Prospect;
    const anaDraft = anaProspect.drafts[0]!;
    assert.equal(
      (await req("POST", `/api/drafts/${anaDraft.id}/sent`, { subject: anaDraft.subject, body: anaDraft.body })).status,
      200,
    );

    // Prospect 2: still Drafting.
    const samId = saveFound(
      db,
      { person: { name: "Sam Patel", role: "PM", company: "Helios" }, angles: [] },
      "Sam Patel leads product at Helios.",
    )!;
    saveWritten(db, samId, null, "linkedin_note", {
      subject: "",
      body: "Hi Sam — enjoyed your Helios roadmap post.",
      kept: { subject: false, parts: [] },
      instruction: "",
      stopped: false,
    });

    const allRows = (await (await req("GET", "/api/tracker")).json()) as TrackerRow[];
    assert.equal(allRows.length, 2);
    const anaRow = allRows.find((r) => r.id === anaId)!;
    const samRow = allRows.find((r) => r.id === samId)!;
    assert.equal(anaRow.stage, "sent");
    assert.equal(anaRow.channel, "email");
    assert.equal(anaRow.company, "North");
    assert.ok(anaRow.lastContactAt);
    assert.equal(samRow.lastContactAt, null); // Saving and drafting aren't contact.
    assert.equal(samRow.stage, "drafting");
    assert.equal(samRow.channel, "linkedin_note");

    // Stage filter & search.
    const sentOnly = (await (await req("GET", "/api/tracker?stage=sent")).json()) as TrackerRow[];
    assert.deepEqual(sentOnly.map((r) => r.id), [anaId]);
    const searchHelios = (await (await req("GET", "/api/tracker?q=helios")).json()) as TrackerRow[];
    assert.deepEqual(searchHelios.map((r) => r.id), [samId]);

    // Dated one-click stage updates with optional note: Sent -> Replied -> Booked.
    const repliedRes = await req("POST", `/api/tracker/${anaId}/events`, {
      kind: "replied",
      note: "Replied warmly, offered Thursday afternoon",
    });
    assert.equal(repliedRes.status, 201);
    const repliedPayload = (await repliedRes.json()) as { event: TrackerEvent; detail: TrackerDetail };
    assert.ok(repliedPayload.event.createdAt);
    assert.equal(repliedPayload.event.note, "Replied warmly, offered Thursday afternoon");
    assert.equal(repliedPayload.detail.stage, "replied");

    const bookedRes = await req("POST", `/api/tracker/${anaId}/events`, {
      kind: "booked",
      note: "Calendar invite sent for Thu 2pm",
    });
    assert.equal(bookedRes.status, 201);
    const bookedPayload = (await bookedRes.json()) as { event: TrackerEvent; detail: TrackerDetail };
    assert.equal(bookedPayload.detail.stage, "booked");
    assert.equal(bookedPayload.detail.events.length, 3);
    assert.equal(bookedPayload.detail.sourceText, "Ana Ruiz is a Staff Engineer at North working on storage.");
    assert.equal(bookedPayload.detail.drafts.length, 1);

    // Search matches note text too.
    const searchNote = (await (await req("GET", "/api/tracker?q=calendar%20invite")).json()) as TrackerRow[];
    assert.deepEqual(searchNote.map((r) => r.id), [anaId]);

    // Undo reverses Booked -> Replied cleanly.
    const undoBooked = await req("DELETE", `/api/tracker/events/${bookedPayload.event.id}`);
    assert.equal(undoBooked.status, 200);
    assert.equal(((await undoBooked.json()) as { detail: TrackerDetail }).detail.stage, "replied");

    // Undo Replied -> Sent, then undo Sent -> Drafting (and clears draft.sent!).
    await req("DELETE", `/api/tracker/events/${repliedPayload.event.id}`);
    const afterUndoReplied = (await (await req("GET", `/api/tracker/${anaId}`)).json()) as TrackerDetail;
    assert.equal(afterUndoReplied.stage, "sent");

    const sentEventId = afterUndoReplied.events[0]!.id;
    await req("DELETE", `/api/tracker/events/${sentEventId}`);
    const afterUndoSent = (await (await req("GET", `/api/tracker/${anaId}`)).json()) as TrackerDetail;
    assert.equal(afterUndoSent.stage, "drafting");
    assert.equal(afterUndoSent.drafts[0]!.sent, null);
  } finally {
    db.close();
  }
});

test("duplicate contacts are caught by name+company, email, and pasted profile text", async () => {
  const { db, req } = makeApp();
  try {
    const firstId = saveFound(
      db,
      { person: { name: "Maya Lin", role: "Scientist", company: "BioCore" }, angles: [] },
      "Maya Lin, Principal Scientist at BioCore",
    )!;
    assert.equal((await req("PUT", `/api/prospects/${firstId}/email`, { email: "maya@biocore.io" })).status, 204);
    assert.equal((await req("POST", `/api/tracker/${firstId}/events`, { kind: "sent", note: "" })).status, 201);

    // Caught from pasted text mentioning the same name & company.
    const fromText = (await (
      await req("POST", "/api/tracker/duplicates", {
        text: "Profile: MAYA LIN\nPrincipal Scientist at BioCore\nPublished 12 papers on CRISPR.",
      })
    ).json()) as { matches: DuplicateMatch[] };
    assert.equal(fromText.matches.length, 1);
    assert.equal(fromText.matches[0]!.id, firstId);
    assert.equal(fromText.matches[0]!.stage, "sent");
    assert.equal(fromText.matches[0]!.reason, "same_name_and_company");

    // Caught by email even with a different company string.
    const fromEmail = (await (
      await req("POST", "/api/tracker/duplicates", {
        name: "M. Lin",
        company: "Other Co",
        email: "MAYA@BIOCORE.IO",
      })
    ).json()) as { matches: DuplicateMatch[] };
    assert.equal(fromEmail.matches.length, 1);
    assert.equal(fromEmail.matches[0]!.reason, "same_email");

    // If a duplicate prospect is saved anyway, its Tracker page surfaces the duplicate warning.
    const secondId = saveFound(
      db,
      { person: { name: "  maya   lin ", role: "Lead", company: "biocore" }, angles: [] },
      "Maya Lin at BioCore",
    )!;
    const secondDetail = (await (await req("GET", `/api/tracker/${secondId}`)).json()) as TrackerDetail;
    assert.equal(secondDetail.duplicates.length, 1);
    assert.equal(secondDetail.duplicates[0]!.id, firstId);
  } finally {
    db.close();
  }
});

test("Do not contact is respected everywhere: blocks drafts, saveWritten, handoffs, mark-sent, and blob nudges", async () => {
  const { db, req } = makeApp();
  try {
    // Set up privacy + about-me + samples + approved voice profile so drafting would normally be allowed.
    await req("POST", "/api/privacy");
    await req("PUT", "/api/about-me", { text: "CS student building developer tools" });
    db.prepare(
      "INSERT INTO samples (channel, text) VALUES ('email', 'Hey — loved your paper.'), ('email', 'Hi — quick chat?'), ('email', 'Hey — saw your talk.')",
    ).run();
    db.prepare("INSERT INTO profiles (status, traits) VALUES ('active', '[]')").run();

    const prospectId = saveFound(
      db,
      { person: { name: "Jordan Blake", role: "Founder", company: "Acme" }, angles: [] },
      "Jordan Blake, Founder at Acme",
    )!;
    assert.equal(addOwnAngle(db, prospectId, "Saw your launch post"), true);

    // Before DNC: blob suggests writing to Jordan Blake.
    const stepBefore = (await (await req("GET", "/api/next-step")).json()) as NextStep;
    assert.equal(stepBefore.step, "write");

    // Create an existing draft before turning on DNC.
    assert.equal(
      saveWritten(db, prospectId, null, "email", {
        subject: "Quick chat?",
        body: "Hey Jordan, saw your launch post.",
        kept: { subject: false, parts: [] },
        instruction: "",
        stopped: false,
      }),
      true,
    );
    const beforeDnc = (await (await req("GET", `/api/prospects/${prospectId}`)).json()) as Prospect;
    const draftId = beforeDnc.drafts[0]!.id;

    // Enable Do not contact.
    const dncRes = await req("PUT", `/api/tracker/${prospectId}/do-not-contact`, { doNotContact: true });
    assert.equal(dncRes.status, 200);
    assert.equal(((await dncRes.json()) as TrackerDetail).doNotContact, true);

    // 1) POST /api/prospects/:id/drafts is blocked with 403.
    const writeRes = await req("POST", `/api/prospects/${prospectId}/drafts`, { channel: "email" });
    assert.equal(writeRes.status, 403);
    assert.match(((await writeRes.json()) as { error: string }).error, /Do not contact/i);

    // 2) Direct saveWritten returns false inside DB transaction.
    assert.equal(
      saveWritten(db, prospectId, null, "linkedin_note", {
        subject: "",
        body: "Should not save",
        kept: { subject: false, parts: [] },
        instruction: "",
        stopped: false,
      }),
      false,
    );

    // 3) Handoff and Mark as sent are both blocked with 403.
    assert.equal((await req("POST", `/api/drafts/${draftId}/handoff`, { via: "gmail" })).status, 403);
    assert.equal(
      (await req("POST", `/api/drafts/${draftId}/sent`, { subject: "Quick chat?", body: "Hey Jordan" })).status,
      403,
    );

    // 4) Blob nextStep no longer nudges to write/choose for a DNC prospect.
    const secondDnc = saveFound(
      db,
      { person: { name: "Alex Doe", role: "VP", company: "Beta" }, angles: [] },
      "Alex Doe at Beta",
    )!;
    addOwnAngle(db, secondDnc, "Read your post");
    await req("PUT", `/api/tracker/${secondDnc}/do-not-contact`, { doNotContact: true });
    const stepAfter = (await (await req("GET", "/api/next-step")).json()) as NextStep;
    assert.equal(stepAfter.step, "ready");

    // Turning Do not contact back off restores access.
    assert.equal((await req("PUT", `/api/tracker/${prospectId}/do-not-contact`, { doNotContact: false })).status, 200);
    assert.equal((await req("POST", `/api/drafts/${draftId}/handoff`, { via: "gmail" })).status, 200);
  } finally {
    db.close();
  }
});
