// Tests for Spec 16: the daily queue and reasons found ahead. Uses a pretend Claude.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/db.ts";
import type { Prospect } from "../server/prospectTypes.ts";
import { markQueue, readQueue } from "../server/queue.ts";
import type { Queue } from "../server/queueTypes.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-s16-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  for (const level of ["log", "error"] as const) mock.method(console, level, () => {});
});
afterEach(() => mock.restoreAll());

let count = 0;
function setup(file = path.join(dir, String(++count), "test.db"), online = true) {
  const db = openDatabase(file);
  const state = { asked: [] as string[], online, connected: true };
  const claude = new Anthropic({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (_url, init) => {
      const { source } = JSON.parse(JSON.parse(String(init!.body)).messages[0].content);
      state.asked.push(source);
      if (!state.online) throw new TypeError("fetch failed");
      const name = source.split("\n")[0];
      const text = JSON.stringify({
        person: { name, role: "", company: "" },
        angles: [{ point: "Ask about it", quote: "ran a big project", why: "", aboutMeQuote: "" }],
      });
      return Response.json({
        id: "m", type: "message", role: "assistant", model: "claude-opus-5-6", stop_sequence: null,
        content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
      });
    },
  });
  const app = createApp(db, claude, { connected: () => state.connected });
  const call = async (method: string, url: string, body?: unknown) =>
    app.request(`/api${url}`, {
      method,
      headers: { host: "127.0.0.1:4317" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const queue = async () => (await (await call("GET", "/queue")).json()) as Queue;
  const names = async () => (await queue()).items.map(({ kind, name }) => `${kind} ${name}`);
  const settled = async () => {
    for (let i = 0; i < 200; i++) {
      if (!db.prepare("SELECT 1 FROM prospects WHERE prep = 'pending'").get()) return;
      await new Promise((done) => setTimeout(done, 5));
    }
    throw new Error("Still finding reasons");
  };
  const add = (name: string) =>
    Number(db.prepare("INSERT INTO prospects (name, role, company, source_text) VALUES (?, '', '', 'x')").run(name).lastInsertRowid);
  const event = (id: number, kind: string, at = new Date(), draftKind = "first") =>
    db.prepare("INSERT INTO events (prospect_id, kind, draft_kind, channel, created_at) VALUES (?, ?, ?, 'email', ?)").run(id, kind, draftKind, at.toISOString());
  return { db, file, state, call, queue, names, settled, add, event };
}
const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

test("replies come first, then follow-ups, then new people", async () => {
  const { db, call, names, add, event } = setup();
  const [fresh, due, replied, recent, blocked] = ["New", "Due", "Replied", "Recent", "Blocked"].map(add) as [number, number, number, number, number];
  event(due, "sent", daysAgo(14));
  event(replied, "sent", daysAgo(3));
  event(replied, "replied", daysAgo(1));
  event(recent, "sent"); // Too soon to follow up.
  await call("PUT", `/tracker/${blocked}/do-not-contact`, { doNotContact: true });
  assert.deepEqual(await names(), ["reply Replied", "follow_up Due", "new New"]);

  // Answering, by any route, takes the reply off.
  event(replied, "sent", new Date(), "reply");
  assert.deepEqual(await names(), ["follow_up Due", "new New"]);
  // When they write again it comes back, even once a chat is booked.
  event(replied, "booked");
  await new Promise((done) => setTimeout(done, 2));
  await call("POST", `/prospects/${replied}/notes`, { kind: "reply", text: "See you Tuesday" });
  assert.equal((await names())[0], "reply Replied");
  for (const kind of ["met", "declined", "closed"]) {
    event(replied, kind);
    assert.ok(!(await names()).includes("reply Replied"), kind);
    db.exec("DELETE FROM events WHERE id = (SELECT max(id) FROM events)");
  }
  event(fresh, "sent");
  assert.ok(!(await names()).includes("new New"));
  db.close();
});

test("the goal limits new people only, and counts what was sent today", async () => {
  const { db, call, queue, add, event } = setup();
  const ids = Array.from({ length: 8 }, (_, i) => add(`P${i}`));
  let now = await queue();
  assert.deepEqual([now.goal, now.sentToday, now.items.length, now.waiting], [5, 0, 5, 3]);
  event(ids[0]!, "sent");
  event(ids[1]!, "sent", daysAgo(1)); // Yesterday's don't count.
  now = await queue();
  assert.deepEqual([now.sentToday, now.items.length, now.waiting], [1, 4, 2]);
  // Follow-ups and answers aren't new messages.
  event(ids[1]!, "sent", new Date(), "follow_up");
  assert.equal((await queue()).sentToday, 1);
  assert.equal((await call("PUT", "/queue/goal", { goal: 1 })).status, 200);
  now = await queue();
  assert.deepEqual([now.items.length, now.waiting], [0, 6]); // Done for today.
  for (const goal of [0, 51, 2.5, "5"]) assert.equal((await call("PUT", "/queue/goal", { goal })).status, 400);
  db.close();
});

test("closing halfway loses nothing, and what was put off stays put off until tomorrow", async () => {
  const first = setup();
  const [a, b, c] = ["A", "B", "C"].map(first.add) as [number, number, number];
  first.event(a, "sent");
  assert.equal((await first.call("POST", `/queue/${b}/marks`, { kind: "later" })).status, 201);
  first.db.exec(`INSERT INTO drafts (prospect_id, channel, body) VALUES (${c}, 'email', 'Half')`);
  const before = await first.queue();
  first.db.close();

  const again = setup(first.file);
  assert.deepEqual(await again.queue(), before);
  assert.deepEqual([before.items.map(({ name }) => name), before.sentToday, before.putOff], [["C"], 1, 1]);
  const tomorrow = readQueue(again.db, new Date(Date.now() + 24 * 60 * 60 * 1000));
  assert.deepEqual([tomorrow.items.map(({ name }) => name), tomorrow.sentToday], [["C", "B"], 0]); // Started ones first.
  again.db.close();
});

test("no answer needed lasts until they write again, and can be undone", async () => {
  const { db, call, names, add, event } = setup();
  const id = add("Ana");
  event(id, "sent", daysAgo(2));
  await call("POST", `/prospects/${id}/notes`, { kind: "reply", text: "Thanks!" });
  const { mark } = (await (await call("POST", `/queue/${id}/marks`, { kind: "dismiss" })).json()) as { mark: number };
  assert.deepEqual(await names(), []);
  assert.equal((await call("DELETE", `/queue/marks/${mark}`)).status, 204);
  assert.deepEqual(await names(), ["reply Ana"]);
  markQueue(db, id, "dismiss");
  await new Promise((done) => setTimeout(done, 2));
  await call("POST", `/prospects/${id}/notes`, { kind: "reply", text: "Actually, are you free?" });
  assert.deepEqual(await names(), ["reply Ana"]);
  assert.equal((await call("POST", "/queue/99/marks", { kind: "later" })).status, 404);
  assert.equal((await call("DELETE", "/queue/marks/99")).status, 404);
  db.close();
});

test("people saved for later get reasons, but never a choice or a draft", async () => {
  const { db, state, call, queue, settled } = setup();
  assert.equal((await call("POST", "/queue/later", { text: "Ana" })).status, 400); // Before the privacy notice.
  await call("POST", "/privacy");
  for (const name of ["Ana", "Max", "Kim"]) {
    assert.equal((await call("POST", "/queue/later", { text: `${name}\nran a big project` })).status, 201);
  }
  await settled();
  assert.equal(state.asked.length, 3); // Once each.
  assert.deepEqual((await queue()).items.map(({ name, prep }) => [name, prep]), [["Kim", "ready"], ["Max", "ready"], ["Ana", "ready"]]);
  const ana = (await (await call("GET", "/prospects/1")).json()) as Prospect;
  assert.deepEqual([ana.angles.length, ana.angles.some(({ chosen }) => chosen), ana.drafts.length], [1, false, 0]);
  assert.equal((await call("POST", "/queue/later", { text: " " })).status, 400);
  db.close();
});

test("finding reasons waits for a connection, survives a restart and can be retried", async () => {
  const first = setup();
  await first.call("POST", "/privacy");
  first.state.connected = false;
  await first.call("POST", "/queue/later", { text: "Ana\nran a big project" });
  assert.equal(first.state.asked.length, 0);
  assert.deepEqual((await first.queue()).items.map(({ prep, preview }) => [prep, preview]), [["pending", "Ana"]]);
  first.db.close();

  const again = setup(first.file, false);
  await again.queue();
  await again.settled();
  const [failed] = (await again.queue()).items;
  assert.equal(failed!.prep, "failed");
  assert.match(failed!.problem, /internet/);
  assert.equal(again.state.asked.length, 1); // It doesn't keep trying, and paying, by itself.
  again.state.online = true;
  assert.equal((await again.call("POST", "/queue/1/retry")).status, 200);
  await again.settled();
  assert.deepEqual((await again.queue()).items.map(({ name, prep, problem }) => [name, prep, problem]), [["Ana", "ready", ""]]);
  assert.equal((await again.call("POST", "/queue/1/retry")).status, 409);
  again.db.close();
});
