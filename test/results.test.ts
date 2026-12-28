// Tests for Spec 18: totals, medians and reply rates, against data counted by hand.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/db.ts";
import { readResults, repliesCsv, weeksCsv } from "../server/results.ts";
import type { TrackerDetail, TrackerRow } from "../server/trackerTypes.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-s18-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
// 5 Jan 2026 is a Monday.
const NOW = new Date("2026-02-04T12:00:00");

let count = 0;
function setup() {
  const db = openDatabase(path.join(dir, String(++count), "test.db"));
  const person = () =>
    Number(db.prepare("INSERT INTO prospects (name, role, company, source_text) VALUES ('Secret Name', '', '', 'x')").run().lastInsertRowid);
  const event = (id: number, kind: string, day: string, { as = "first", channel = "email", seconds = 0, hour = "10:00", origin = "" } = {}) => {
    let draft: number | bigint | null = null;
    if (origin) {
      const angle = db.prepare("INSERT INTO angles (prospect_id, origin, point, quote) VALUES (?, ?, 'p', 'q')").run(id, origin).lastInsertRowid;
      draft = db.prepare("INSERT INTO drafts (prospect_id, angle_id, channel, body) VALUES (?, ?, ?, 'b')").run(id, angle, channel).lastInsertRowid;
    }
    db.prepare("INSERT INTO events (prospect_id, draft_id, kind, draft_kind, channel, active_seconds, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, draft, kind, as, channel, seconds, new Date(`${day}T${hour}:00`).toISOString());
  };
  return { db, person, event };
}

test("known data gives the expected weeks and totals, matching the Tracker", async () => {
  const { db, person, event } = setup();
  const [a, b, c] = [person(), person(), person()];
  event(a, "sent", "2026-01-05", { seconds: 60 }); // Monday.
  event(b, "sent", "2026-01-11", { seconds: 240, hour: "23:30" }); // Sunday night, still the same week.
  event(c, "sent", "2026-01-12", { seconds: 120 }); // The next Monday.
  event(c, "sent", "2026-01-13"); // Marked in the Tracker, so not timed.
  event(a, "replied", "2026-01-13");
  event(a, "replied", "2026-01-27"); // The same person again.
  event(a, "sent", "2026-01-14", { as: "reply", seconds: 30 });
  event(a, "booked", "2026-01-28");
  event(a, "met", "2026-01-30");
  const { weeks, total } = readResults(db, NOW);
  assert.deepEqual(weeks, [
    { start: "2026-02-02", sent: 0, minutes: null, timed: 0, replied: 0, booked: 0, met: 0 },
    { start: "2026-01-26", sent: 0, minutes: null, timed: 0, replied: 0, booked: 1, met: 1 },
    { start: "2026-01-19", sent: 0, minutes: null, timed: 0, replied: 0, booked: 0, met: 0 },
    { start: "2026-01-12", sent: 3, minutes: 1.3, timed: 2, replied: 1, booked: 0, met: 0 }, // 75 seconds.
    { start: "2026-01-05", sent: 2, minutes: 2.5, timed: 2, replied: 0, booked: 0, met: 0 },
  ]);
  assert.deepEqual(total, { sent: 5, minutes: 1.5, timed: 4, replied: 1, booked: 1, met: 1 });
  for (const key of ["sent", "replied", "booked", "met"] as const) {
    assert.equal(weeks.reduce((sum, week) => sum + week[key], 0), total[key], key);
  }

  // The same numbers, counted from what the Tracker itself shows.
  const app = createApp(db, new Anthropic({ apiKey: "test" }));
  const get = async <T>(url: string) => (await (await app.request(`/api${url}`, { headers: { host: "127.0.0.1:4317" } })).json()) as T;
  const people = await Promise.all((await get<TrackerRow[]>("/tracker")).map(({ id }) => get<TrackerDetail>(`/tracker/${id}`)));
  assert.equal(people.flatMap(({ events }) => events).filter(({ kind }) => kind === "sent").length, total.sent);
  for (const kind of ["replied", "booked", "met"] as const) {
    assert.equal(people.filter(({ events }) => events.some((one) => one.kind === kind)).length, total[kind], kind);
  }
  db.close();
});

test("an answer counts for the last message before it", () => {
  const { db, person, event } = setup();
  const rates = () => {
    const { overall, comparisons } = readResults(db, NOW);
    return [overall, ...comparisons[2]!.groups].map(({ label, messages, answered }) => `${label} ${answered}/${messages}`);
  };
  const a = person();
  event(a, "sent", "2026-01-05");
  event(a, "sent", "2026-01-12", { as: "follow_up" });
  event(a, "declined", "2026-01-13"); // An answer, though not the one hoped for.
  event(a, "sent", "2026-01-14", { as: "reply" }); // Not asking for a chat.
  assert.deepEqual(rates(), ["All messages 1/2", "First message 0/1", "Follow-up 1 1/1"]);
  const b = person();
  event(b, "sent", "2026-01-05", { hour: "15:00" });
  event(b, "replied", "2026-01-05", { hour: "12:00" }); // Recorded later, for the same day.
  event(b, "sent", "2026-01-06", { as: "follow_up" });
  assert.deepEqual(rates(), ["All messages 2/4", "First message 1/2", "Follow-up 1 1/2"]);
  const c = person();
  event(c, "sent", "2026-01-05");
  event(c, "closed", "2026-01-20"); // Given up on.
  assert.equal(rates()[0], "All messages 2/5");
  db.close();
});

test("recent messages don't count, and the 14th day does", () => {
  const { db, person, event } = setup();
  event(person(), "sent", "2026-01-21", { hour: "23:00" }); // 14 days before.
  const recent = person();
  event(recent, "sent", "2026-01-22");
  event(recent, "replied", "2026-01-23"); // Left out even though they answered, or the rate would be too high.
  const { overall, waiting } = readResults(db, NOW);
  assert.deepEqual([overall.messages, overall.answered, waiting], [1, 0, 1]);
  db.close();
});

test("groups under 20 never get a percentage, on screen or in the files", () => {
  const { db, person, event } = setup();
  for (let i = 0; i < 20; i++) {
    const id = person();
    event(id, "sent", "2026-01-05", { origin: "ai" });
    if (i < 7) event(id, "replied", "2026-01-06");
  }
  for (let i = 0; i < 19; i++) {
    const id = person();
    event(id, "sent", "2026-01-05", { origin: "user", channel: "linkedin_message" });
    event(id, "replied", "2026-01-06"); // Every one answered, and still too few to say.
  }
  const results = readResults(db, NOW);
  assert.deepEqual(results.overall, { label: "All messages", messages: 39, answered: 26, rate: 67 });
  assert.deepEqual(results.comparisons, [
    { title: "Channel", groups: [
      { label: "Email", messages: 20, answered: 7, rate: 35 },
      { label: "LinkedIn message", messages: 19, answered: 19, rate: null },
    ] },
    { title: "Reason", groups: [
      { label: "Suggested by me", messages: 20, answered: 7, rate: 35 },
      { label: "Written by you", messages: 19, answered: 19, rate: null },
    ] },
    { title: "First message or follow-up", groups: [{ label: "First message", messages: 39, answered: 26, rate: 67 }] },
  ]);
  const csv = repliesCsv(results).split("\r\n");
  assert.ok(csv.includes("Channel,Email,20,7,35,"));
  assert.ok(csv.includes("Channel,LinkedIn message,19,19,,Too early to tell"));
  assert.equal(weeksCsv(results).split("\r\n").at(-2), "total,39,,0,26,0,0");
  // Every row has the same number of columns, and nobody's details are in the files.
  for (const file of [repliesCsv(results), weeksCsv(results)]) {
    assert.equal(new Set(file.trim().split("\r\n").map((row) => row.split(",").length)).size, 1);
    assert.doesNotMatch(file, /Secret/);
  }
  db.close();
});

test("an empty app has no weeks, and the downloads are files", async () => {
  const { db } = setup();
  assert.deepEqual(readResults(db, NOW).weeks, []);
  const app = createApp(db, new Anthropic({ apiKey: "test" }));
  for (const name of ["weeks", "replies"]) {
    const response = await app.request(`/api/results/${name}.csv`, { headers: { host: "127.0.0.1:4317" } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-disposition")!, /attachment; filename=".+\.csv"/);
  }
  db.close();
});
