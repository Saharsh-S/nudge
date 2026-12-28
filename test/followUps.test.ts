// Tests for Spec 15: due dates, cancelling, snooze and skip, and later messages. Uses a pretend Claude.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "../server/app.ts";
import { exportAllData } from "../server/backups.ts";
import { migrate, openDatabase } from "../server/db.ts";
import { runInstantChecks } from "../server/draftChecks.ts";
import { readDrafts } from "../server/drafts.ts";
import type { DraftKind } from "../server/draftTypes.ts";
import { listDue, readFollowUp, skip, snooze } from "../server/followUps.ts";
import { addBusinessDays, type FollowUpList, localDate, toBusinessDay } from "../server/followUpTypes.ts";
import type { TrackerDetail, TrackerRow } from "../server/trackerTypes.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-s15-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  for (const level of ["log", "error"] as const) mock.method(console, level, () => {});
});
afterEach(() => mock.restoreAll());

const FIRST = "Hey Ana,\n\nYour school streets work in Porto is why I'm writing. I study biology and care about how kids get to school. Up for a 15-minute chat?\n\nJo";
const at = (day: string) => new Date(`${day}T10:00:00`);

let count = 0;
async function setup() {
  const db = openDatabase(path.join(dir, String(++count), "test.db"));
  const state = { sent: [] as any[], text: "" };
  const claude = new Anthropic({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (_url, init) => {
      state.sent.push(JSON.parse(String(init!.body)));
      const line = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
      const reply = [
        line("message_start", { message: {
          id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [],
          stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 },
        } }),
        line("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
        line("content_block_delta", { index: 0, delta: { type: "text_delta", text: state.text } }),
        line("content_block_stop", { index: 0 }),
        line("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } }),
        line("message_stop", {}),
      ].join("");
      return new Response(reply, { headers: { "content-type": "text/event-stream" } });
    },
  });
  const app = createApp(db, claude);
  const call = async (method: string, url: string, body?: unknown) =>
    app.request(`/api${url}`, {
      method,
      headers: { host: "127.0.0.1:4317" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const detail = async () => (await (await call("GET", "/tracker/1")).json()) as TrackerDetail;
  const due = async () => (await (await call("GET", "/follow-ups")).json()) as FollowUpList;
  const write = async (kind: DraftKind, text: string, more: object = {}) => {
    state.text = text;
    const response = await call("POST", "/prospects/1/drafts", { channel: "email", kind, ...more });
    const reply = await response.text();
    return { status: response.status, reply };
  };
  /** Marks the unsent draft of this kind as sent, optionally on an earlier day. */
  const send = async (kind: DraftKind, day?: string) => {
    const draft = readDrafts(db, 1).find((one) => one.kind === kind && !one.sent)!;
    const { subject, body } = draft;
    assert.equal((await call("POST", `/drafts/${draft.id}/sent`, { subject, body })).status, 200);
    if (day) db.prepare("UPDATE events SET created_at = ? WHERE id = (SELECT max(id) FROM events)").run(at(day).toISOString());
  };
  await call("POST", "/privacy");
  await call("PUT", "/about-me", { text: "Studies biology" });
  await call("POST", "/samples", { channel: "email", texts: ["MY SAMPLE"] });
  db.prepare("INSERT INTO profiles (status, traits) VALUES ('active', ?)").run(
    JSON.stringify([{ id: "a", section: "openings", channel: null, text: "Opens with Hey", evidence: [], outOf: 1, status: "confirmed" }]),
  );
  db.exec(`INSERT INTO prospects (name, role, company, source_text) VALUES ('Ana', 'Planner', 'Porto', 'WHOLE PROFILE');
    INSERT INTO angles (prospect_id, origin, point, quote, chosen) VALUES (1, 'ai', 'SCHOOL STREETS', 'Led twelve school streets', 1)`);
  await write("first", `Subject: School streets\n\n${FIRST}`);
  return { db, state, call, detail, due, write, send, last: () => JSON.parse(state.sent.at(-1).messages[0].content) };
}

test("due dates count business days and skip weekends", () => {
  // 5 Jan 2026 is a Monday.
  for (const [from, days, to] of [
    ["2026-01-05", 5, "2026-01-12"],
    ["2026-01-08", 1, "2026-01-09"],
    ["2026-01-09", 1, "2026-01-12"],
    ["2026-01-09", 5, "2026-01-16"],
    ["2026-01-10", 5, "2026-01-16"], // Sent on a Saturday or Sunday.
    ["2026-01-11", 5, "2026-01-16"],
    ["2026-01-05", 10, "2026-01-19"],
    ["2026-12-28", 5, "2027-01-04"],
    ["2028-02-28", 2, "2028-03-01"], // Leap year.
    ["2026-03-06", 1, "2026-03-09"], // The clocks change in the US.
    ["2026-03-27", 1, "2026-03-30"], // And in Europe.
  ] as const) {
    assert.equal(addBusinessDays(from, days), to, `${from} + ${days}`);
  }
  for (let day = 1; day <= 28; day++) {
    for (let wait = 1; wait <= 10; wait++) {
      const to = addBusinessDays(`2026-02-${String(day).padStart(2, "0")}`, wait);
      assert.ok(![0, 6].includes(new Date(`${to}T00:00:00Z`).getUTCDay()), to);
    }
  }
  assert.deepEqual(["2026-01-09", "2026-01-10", "2026-01-11"].map(toBusinessDay), ["2026-01-09", "2026-01-12", "2026-01-12"]);
});

test("a follow-up is due after the wait, which can change", async () => {
  const { db, call, send } = await setup();
  assert.equal(readFollowUp(db, 1), null); // Nothing sent yet.
  await send("first", "2026-01-08"); // A Thursday.
  const on = (day: string) => readFollowUp(db, 1, at(day))!;
  assert.equal(on("2026-01-14").dueOn, "2026-01-15");
  assert.equal(on("2026-01-14").due, false);
  assert.equal(on("2026-01-15").due, true);
  assert.deepEqual(listDue(db, at("2026-01-15")).map(({ name }) => name), ["Ana"]);
  assert.equal((await call("PUT", "/follow-ups/settings", { waitDays: 2, max: 1 })).status, 200);
  assert.deepEqual([on("2026-01-12").dueOn, on("2026-01-12").max], ["2026-01-12", 1]);
  for (const bad of [{ waitDays: 0, max: 2 }, { waitDays: 5, max: 6 }, { waitDays: 1.5, max: 2 }, {}]) {
    assert.equal((await call("PUT", "/follow-ups/settings", bad)).status, 400);
  }
  db.close();
});

test("someone marked as sent last week is due, and the blob says so", async () => {
  const { db, call, due } = await setup();
  const step = async () => (await call("GET", "/next-step")).json();
  const old = localDate(new Date(Date.now() - 10 * 24 * 60 * 60 * 1000));
  const saved = await call("POST", "/tracker/1/events", { kind: "sent", date: old });
  assert.equal(saved.status, 201);
  assert.deepEqual((await due()).due.map(({ name, lastSentOn }) => [name, lastSentOn]), [["Ana", old]]);
  assert.deepEqual(await step(), { step: "follow_up", name: "Ana", count: 1 });
  const tomorrow = localDate(new Date(Date.now() + 24 * 60 * 60 * 1000));
  for (const date of [tomorrow, "2026-02-30", "last week"]) {
    assert.equal((await call("POST", "/tracker/1/events", { kind: "sent", date })).status, 400);
  }
  await call("POST", "/tracker/1/events", { kind: "replied" });
  assert.deepEqual((await due()).due, []);
  assert.deepEqual(await step(), { step: "ready" });
  db.close();
});

test("a reply, an ending or Do not contact cancels it, and undoing brings it back", async () => {
  const { db, call, send, detail, write } = await setup();
  await send("first", "2026-01-05");
  const isDue = () => listDue(db, at("2026-06-01")).length === 1;
  assert.ok(isDue());
  for (const kind of ["replied", "booked", "met", "declined", "closed"]) {
    const { event } = (await (await call("POST", "/tracker/1/events", { kind })).json()) as { event: { id: number } };
    assert.ok(!isDue(), kind);
    // Even if something was sent afterwards.
    db.exec("INSERT INTO events (prospect_id, kind, channel, created_at) VALUES (1, 'sent', 'email', '2026-01-06T10:00:00Z')");
    assert.ok(!isDue(), `${kind}, then sent`);
    assert.equal((await write("follow_up", "Hey")).status, 409);
    db.exec("DELETE FROM events WHERE id = (SELECT max(id) FROM events)");
    await call("DELETE", `/tracker/events/${event.id}`);
    assert.ok(isDue(), `${kind} undone`);
  }
  await call("PUT", "/tracker/1/do-not-contact", { doNotContact: true });
  assert.ok(!isDue());
  await call("PUT", "/tracker/1/do-not-contact", { doNotContact: false });

  // Pasting their reply is enough.
  assert.equal((await call("POST", "/prospects/1/notes", { kind: "reply", text: "Sure!" })).status, 201);
  assert.ok(!isDue());
  assert.equal((await detail()).stage, "replied");
  // Undoing that stage takes the text with it, so it can't stay cancelled for no visible reason.
  await call("DELETE", `/tracker/events/${(await detail()).events[0]!.id}`);
  assert.deepEqual((await detail()).notes, []);
  assert.ok(isDue());
  db.close();
});

test("snooze and skip move the date, count correctly and can be undone", async () => {
  const { db, call, send } = await setup();
  await send("first", "2026-01-05");
  const on = (day: string) => readFollowUp(db, 1, at(day))!;
  snooze(db, 1, "2026-01-17", at("2026-01-12")); // A Saturday.
  assert.deepEqual([on("2026-01-16").due, on("2026-01-16").dueOn], [false, "2026-01-19"]);
  assert.equal((await call("POST", "/follow-ups/1/undo")).status, 200);
  assert.equal(on("2026-01-12").dueOn, "2026-01-12");
  assert.equal((await call("POST", "/follow-ups/1/undo")).status, 409);

  skip(db, 1, at("2026-01-12"));
  assert.deepEqual([on("2026-01-12").dueOn, on("2026-01-12").used, on("2026-01-12").suggest], ["2026-01-19", 1, "follow_up"]);
  skip(db, 1, at("2026-01-19"));
  assert.deepEqual([on("2026-01-26").due, on("2026-01-26").suggest], [true, "close"]);
  assert.equal(skip(db, 1), false); // Nothing left to skip.
  assert.equal((await call("POST", "/follow-ups/1/snooze", { until: "2020-01-01" })).status, 400);
  assert.equal((await call("POST", "/follow-ups/99/snooze", { until: "2099-01-01" })).status, 409);
  db.close();
});

test("two follow-ups, each kept, then a suggestion to close", async () => {
  const { db, call, send, write, last, state, detail } = await setup();
  assert.equal((await write("follow_up", "Hey")).status, 409); // Nothing sent yet.
  await send("first", "2026-01-05");
  await write("follow_up", "Subject: Ignored\n\nHey Ana,\n\nI'd like to hear how families took to the car-free hour. Free for 15 minutes?\n\nJo");
  const sentToClaude = last();
  assert.deepEqual(sentToClaude.alreadySent, [{ subject: "School streets", body: FIRST }]);
  assert.equal(sentToClaude.reason.topic, "SCHOOL STREETS");
  // In the user's voice, from the same samples and profile as a first message.
  assert.deepEqual([sentToClaude.voice[0].text, sentToClaude.samples[0].text], ["Opens with Hey", "MY SAMPLE"]);
  assert.match(state.sent.at(-1).system, /just bumping this/);
  assert.match(state.sent.at(-1).system, /at most \d+ words\. It must be clearly shorter/);

  const [draft] = readDrafts(db, 1).filter(({ kind }) => kind === "follow_up");
  assert.equal(draft!.subject, "Re: School streets");
  assert.deepEqual(
    runInstantChecks({ channel: "email", draft: draft!, noteLimit: 200, personName: "Ana", avoid: [], kind: "follow_up", alreadySent: [{ subject: "", body: FIRST }] }),
    [],
  );
  assert.equal(draft!.versions[0]!.kept.subject, false); // The user didn't type that subject.
  // The first message is untouched.
  assert.equal(readDrafts(db, 1).find(({ kind }) => kind === "first")!.body, FIRST);

  await send("follow_up", "2026-01-12");
  assert.deepEqual([readFollowUp(db, 1, at("2026-01-19"))!.used, readFollowUp(db, 1, at("2026-01-19"))!.suggest], [1, "follow_up"]);
  await write("follow_up", "Subject: x\n\nHey Ana, one more idea. Coffee?");
  assert.equal(last().alreadySent.length, 2);
  await send("follow_up", "2026-01-19");
  const bodies = readDrafts(db, 1).filter(({ kind }) => kind === "follow_up").map(({ body }) => body);
  assert.equal(new Set(bodies).size, 2); // The second didn't replace the first.
  assert.deepEqual([readFollowUp(db, 1, at("2026-01-26"))!.due, readFollowUp(db, 1, at("2026-01-26"))!.suggest], [true, "close"]);
  assert.equal((await write("follow_up", "Hey")).status, 409);
  assert.equal((await detail()).stage, "sent");
  assert.equal((await write("follow_up", "Hey", { channel: "linkedin_note" })).status, 400);
  assert.equal((await call("POST", "/tracker/1/events", { kind: "closed" })).status, 201);
  assert.deepEqual(listDue(db, at("2026-06-01")), []);
  db.close();
});

test("the checks catch guilt, bumping, repeats and long follow-ups", () => {
  const alreadySent = [{ subject: "", body: FIRST }];
  const kinds = (body: string, kind: DraftKind = "follow_up") =>
    runInstantChecks({ channel: "email", draft: { subject: "", body }, noteLimit: 200, personName: "Ana", avoid: [], kind, alreadySent })
      .map((issue) => issue.kind);
  for (const phrase of [
    "Just bumping this.", "Circling back here.", "Just checking in.", "I haven't heard back.", "I haven’t heard from you.",
    "Following up on my note.", "In case you missed it, hi.", "Did you see my email.", "This is my last email.",
  ]) {
    assert.ok(kinds(`Hey Ana, ${phrase} Up for a chat?`).includes("pressure"), phrase);
  }
  assert.deepEqual(kinds("Hey Ana, how did the first street go? Jo"), []);
  assert.ok(kinds("Hey Ana, I study biology and care about how kids get to school. Chat?").includes("repeat"));
  assert.ok(kinds(`${"word ".repeat(40)}. Chat?`).includes("length"));
  assert.deepEqual(kinds("Hey Ana, thanks for the time today. Jo", "thank_you"), []); // No ask needed.
  assert.deepEqual(kinds("Hey Ana, no problem at all. Jo", "reply"), []);
  assert.deepEqual(kinds("Hey Ana, no problem at all. Jo", "first"), ["missing_ask"]);
});

test("a reply is answered from what they wrote, without going back to Sent", async () => {
  const { db, call, send, write, last, detail } = await setup();
  await send("first");
  assert.equal((await write("reply", "Hey")).status, 409); // Nothing to answer yet.
  await call("POST", "/prospects/1/notes", { kind: "reply", text: "Sure, what do you want to know?" });
  await write("reply", "Subject: x\n\nHey Ana, thanks! How the first street began. Jo");
  assert.equal(last().theirReply, "Sure, what do you want to know?");
  await send("reply");
  assert.equal((await detail()).stage, "replied");
  // A reply that comes later doesn't move a booked chat back.
  await call("POST", "/tracker/1/events", { kind: "booked" });
  await call("POST", "/prospects/1/notes", { kind: "reply", text: "See you then" });
  assert.equal((await detail()).stage, "booked");
  await write("reply", "Subject: x\n\nHey Ana, see you then. Jo");
  assert.equal(last().theirReply, "See you then");
  assert.equal(readDrafts(db, 1).filter(({ kind }) => kind === "reply").length, 2);
  for (const bad of [{ kind: "reply", text: "  " }, { kind: "other", text: "x" }, {}]) {
    assert.equal((await call("POST", "/prospects/1/notes", bad)).status, 400);
  }
  assert.equal((await call("POST", "/prospects/99/notes", { kind: "reply", text: "x" })).status, 404);
  db.close();
});

test("a thank-you note is given only what the user typed", async () => {
  const { db, state, call, send, write, last, detail } = await setup();
  await send("first");
  await call("POST", "/prospects/1/notes", { kind: "reply", text: "THEIR REPLY" });
  assert.equal((await write("thank_you", "Hey")).status, 409);
  await call("POST", "/prospects/1/notes", { kind: "chat", text: "She said to start with one street" });
  assert.equal((await detail()).stage, "met");
  await write("thank_you", "Subject: Thanks\n\nHey Ana, starting with one street helps. Jo");
  assert.deepEqual([last().person, last().chat], [{ name: "Ana" }, "She said to start with one street"]);
  // Also when asked for a change, which for other messages brings in the saved text.
  await write("thank_you", "Subject: Thanks\n\nHey Ana, one street it is. Jo", { instruction: "Mention her work" });
  for (const request of state.sent.slice(-2)) {
    assert.doesNotMatch(JSON.stringify(request.messages), /WHOLE PROFILE|SCHOOL STREETS|Led twelve|THEIR REPLY|Planner|Porto/);
  }
  // Its facts are checked against the same words and nothing else.
  const draft = readDrafts(db, 1).find(({ kind }) => kind === "thank_you")!;
  await call("POST", `/drafts/${draft.id}/check`, { subject: draft.subject, body: draft.body });
  const check = JSON.parse(state.sent.at(-1).messages[0].content);
  assert.deepEqual([check.sourceText, check.userReasons], ["", ["She said to start with one street"]]);
  assert.deepEqual(check.person, { name: "Ana", role: "", company: "" });
  await send("thank_you");
  assert.equal((await detail()).stage, "met");

  // It's all in the export, and goes when the person does.
  const exported = JSON.stringify(exportAllData(db));
  assert.match(exported, /THEIR REPLY/);
  assert.match(exported, /start with one street/);
  await call("DELETE", "/prospects/1");
  for (const table of ["notes", "events", "drafts", "follow_up_actions"]) {
    assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n, 0, table);
  }
  db.close();
});

test("updating keeps every draft, version, sent message and link between them", () => {
  const folder = path.join(dir, "upgrade");
  const old = path.join(folder, "migrations");
  fs.mkdirSync(old, { recursive: true });
  const real = path.resolve(import.meta.dirname, "../server/migrations");
  for (const name of fs.readdirSync(real)) if (name < "010") fs.copyFileSync(path.join(real, name), path.join(old, name));
  const file = path.join(folder, "test.db");
  const before = new DatabaseSync(file);
  before.exec("PRAGMA foreign_keys = ON");
  migrate(before, old);
  before.exec(`INSERT INTO prospects (name, role, company, source_text) VALUES ('Ana', '', '', 'x');
    INSERT INTO drafts (prospect_id, channel, subject, body, active_seconds, sent_at, final_body)
      VALUES (1, 'email', 'S', 'Hello', 42, '2026-01-05T10:00:00Z', 'Hello');
    INSERT INTO draft_versions (draft_id, author, subject, body, kept) VALUES (1, 'ai', 'S', 'Hello', '{"subject":false,"parts":[]}');
    UPDATE drafts SET version_id = 1;
    INSERT INTO events (prospect_id, draft_id, kind, channel, final_body, rating) VALUES (1, 1, 'sent', 'email', 'Hello', 'close')`);
  before.close();

  const db = openDatabase(file);
  const [draft] = readDrafts(db, 1);
  assert.deepEqual(
    [draft!.kind, draft!.body, draft!.versions.length, draft!.versionId, draft!.sent?.rating],
    ["first", "Hello", 1, 1, "close"],
  );
  assert.deepEqual({ ...db.prepare("SELECT active_seconds AS s, final_body AS f, round AS r FROM drafts").get() }, { s: 42, f: "Hello", r: 1 });
  assert.equal(db.prepare("SELECT draft_kind AS k FROM events").get()!.k, "first");
  // Links still work, and are enforced again.
  assert.equal(db.prepare("PRAGMA foreign_keys").get()!.foreign_keys, 1);
  db.exec("DELETE FROM drafts");
  assert.equal(db.prepare("SELECT count(*) AS n FROM draft_versions").get()!.n, 0);
  assert.equal(db.prepare("SELECT draft_id AS d FROM events").get()!.d, null);
  db.close();
});

test("undoing a sent follow-up is safe when the next one has been started", async () => {
  const { db, call, send, write, detail } = await setup();
  await send("first", "2026-01-05");
  await write("follow_up", "Subject: x\n\nHey Ana, one. Chat?");
  await send("follow_up", "2026-01-12");
  await write("follow_up", "Subject: x\n\nHey Ana, two. Chat?");
  const event = (await detail()).events[0]!;
  assert.equal(event.draftKind, "follow_up");
  assert.equal((await call("DELETE", `/tracker/events/${event.id}`)).status, 200);
  assert.equal(readFollowUp(db, 1)!.used, 0);
  const rows = (await (await call("GET", "/tracker")).json()) as TrackerRow[];
  assert.equal(rows[0]!.stage, "sent");
  db.close();
});
