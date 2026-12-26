// Uses a pretend Claude, so nothing here costs money.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import type { AiEvent } from "../server/ai/events.ts";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/db.ts";
import { pickSamples } from "../server/drafts.ts";
import { splitDraft } from "../server/draftTypes.ts";
import type { Prospect } from "../server/prospectTypes.ts";
import type { Setup } from "../server/routes/samples.ts";
import { createAutosave, type SaveState } from "../web/src/autosave.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-"));
after(() => fs.rmSync(dir, { recursive: true }));
let logs: string[];
beforeEach(() => {
  logs = [];
  for (const level of ["log", "error"] as const) {
    mock.method(console, level, (...parts: unknown[]) => logs.push(parts.join(" ")));
  }
});
afterEach(() => mock.restoreAll());

const TRAITS = [
  { id: "a", section: "openings", channel: null, text: "Opens with Hey", evidence: [], outOf: 3, status: "confirmed" },
  { id: "b", section: "asks", channel: "linkedin_note", text: "Notes are blunt", evidence: [], outOf: 3, status: "edited" },
  { id: "c", section: "avoid", channel: null, text: "REJECTED TRAIT", evidence: [], outOf: 3, status: "rejected" },
  { id: "d", section: "avoid", channel: null, text: "PENDING TRAIT", evidence: [], outOf: 3, status: "pending" },
];

let count = 0;
async function setup({ voice = true } = {}) {
  const file = path.join(dir, String(++count), "test.db");
  const db = openDatabase(file);
  const state = { sent: [] as any[], parts: ["Subject: School ", "streets\n\nHey Ana,", "\nUp for a chat?"], stop: "end_turn", hold: null as Promise<void> | null };
  const claude = new Anthropic({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (_url, init) => {
      state.sent.push(JSON.parse(String(init!.body)));
      const { parts, stop, hold } = state;
      const line = (type: string, data: object) =>
        new TextEncoder().encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const body = new ReadableStream({
        async start(stream) {
          init!.signal!.addEventListener("abort", () => stream.error(init!.signal!.reason));
          stream.enqueue(line("message_start", { message: {
            id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [],
            stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 },
          } }));
          stream.enqueue(line("content_block_start", { index: 0, content_block: { type: "text", text: "" } }));
          for (const text of parts) {
            stream.enqueue(line("content_block_delta", { index: 0, delta: { type: "text_delta", text } }));
          }
          if (hold) await hold;
          if (init!.signal!.aborted) return;
          stream.enqueue(line("content_block_stop", { index: 0 }));
          stream.enqueue(line("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 2 } }));
          stream.enqueue(line("message_stop", {}));
          stream.close();
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  });
  const app = createApp(db, claude);
  const call = async (method: string, url: string, body?: unknown) =>
    app.request(`/api${url}`, {
      method,
      headers: { host: "127.0.0.1:4317" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const read = async (id = 1) => (await (await call("GET", `/prospects/${id}`)).json()) as Prospect;
  const write = async (channel = "email", id = 1) => {
    const response = await call("POST", `/prospects/${id}/drafts`, { channel });
    const text = await response.text();
    return { status: response.status, events: response.ok ? text.trim().split("\n").map((l) => JSON.parse(l) as AiEvent) : [] };
  };
  const lastSent = () => JSON.parse(state.sent.at(-1).messages[0].content);
  await call("POST", "/privacy");
  await call("PUT", "/about-me", { text: "Studies biology" });
  for (const [channel, text] of [["email", "old email"], ["linkedin_note", "a note"], ["email", "new email"], ["linkedin_message", "a message"]]) {
    await call("POST", "/samples", { channel, texts: [text] });
  }
  if (voice) db.prepare("INSERT INTO profiles (status, traits) VALUES ('active', ?)").run(JSON.stringify(TRAITS));
  const person = db.prepare("INSERT INTO prospects (name, role, company, source_text) VALUES (?, 'Planner', 'Porto', 'WHOLE PROFILE TEXT')");
  const angle = db.prepare("INSERT INTO angles (prospect_id, origin, point, why, quote, chosen) VALUES (?, 'ai', ?, 'WHY TEXT', ?, ?)");
  for (const [id, name] of [[1, "Ana"], [2, "Lee"]] as const) {
    person.run(name);
    angle.run(id, "Ask about school streets", "Led twelve school streets", 1);
    angle.run(id, "OTHER ANGLE", "OTHER QUOTE", 0);
  }
  return { db, file, state, call, read, write, lastSent };
}

test("a reply splits into subject and body, even while it's arriving", () => {
  const reply = "Subject: Hello there\n\nHey Ana,\n\nChat?";
  assert.deepEqual(splitDraft("email", reply), { subject: "Hello there", body: "Hey Ana,\n\nChat?" });
  for (let i = 1; i <= reply.length; i++) {
    const { subject, body } = splitDraft("email", reply.slice(0, i));
    assert.ok("Hello there".startsWith(subject) && "Hey Ana,\n\nChat?".startsWith(body), reply.slice(0, i));
  }
  assert.deepEqual(splitDraft("email", "Hey Ana"), { subject: "", body: "Hey Ana" });
  assert.deepEqual(splitDraft("linkedin_note", "Subject: Hi\n\nHey"), { subject: "", body: "Hey" });
});

test("same-channel samples come first, newest first, up to three", () => {
  const make = (id: number, channel: "email" | "linkedin_note") => ({ id, channel, text: "" });
  const samples = [make(1, "linkedin_note"), make(2, "email"), make(3, "email"), make(4, "linkedin_note")];
  assert.deepEqual(pickSamples(samples, "linkedin_note").map(({ id }) => id), [4, 1, 3]);
});

test("a draft streams in and is saved, for all three channels", async () => {
  const { db, file, state, write } = await setup();
  const { events } = await write();
  assert.equal(events[0]!.type, "text");
  assert.deepEqual(events.at(-1), { type: "done" });
  state.parts = ["Hey Ana, ", "chat?"];
  await write("linkedin_note");
  await write("linkedin_message");
  db.close();

  // As after a restart.
  const again = openDatabase(file);
  const saved = again.prepare("SELECT channel, subject, body, edited, angle_id FROM drafts ORDER BY id").all().map((row) => Object.values(row));
  assert.deepEqual(saved, [
    ["email", "School streets", "Hey Ana,\nUp for a chat?", 0, 1],
    ["linkedin_note", "", "Hey Ana, chat?", 0, 1],
    ["linkedin_message", "", "Hey Ana, chat?", 0, 1],
  ]);
  again.close();
});

test("Claude gets only the chosen reason and About me as facts", async () => {
  const { db, state, call, write, lastSent } = await setup();
  await write();
  assert.deepEqual(lastSent(), {
    person: { name: "Ana", role: "Planner", company: "Porto" },
    reason: { topic: "Ask about school streets", quote: "Led twelve school streets", writtenByUser: false },
    aboutMe: "Studies biology",
    voice: [{ section: "openings", text: "Opens with Hey" }],
    samples: [
      { channel: "email", text: "new email" },
      { channel: "email", text: "old email" },
      { channel: "linkedin_message", text: "a message" },
    ],
    earlier: [],
  });
  assert.doesNotMatch(JSON.stringify(state.sent), /WHOLE PROFILE|OTHER|WHY TEXT|REJECTED|PENDING/);
  assert.equal(state.sent[0].output_config.effort, "low");

  await call("PUT", "/note-limit", { limit: 300 });
  await write("linkedin_note");
  assert.match(state.sent.at(-1).system, /300 characters/);
  assert.deepEqual(lastSent().voice.map(({ text }: { text: string }) => text), ["Opens with Hey", "Notes are blunt"]);
  assert.deepEqual(lastSent().earlier, []); // Only other people's messages count as earlier.
  await write("email", 2);
  assert.equal(lastSent().earlier.length, 2);
  db.close();
});

test("edits are saved, and writing again replaces them only when it finishes", async () => {
  const { db, state, call, read, write } = await setup();
  await write();
  const [draft] = (await read()).drafts;
  assert.equal((await call("PUT", `/drafts/${draft!.id}`, { subject: "Mine", body: "My words " })).status, 204);
  const mine = async () => {
    const [{ subject, body, edited }] = (await read()).drafts as [Prospect["drafts"][number]];
    return [subject, body, edited];
  };
  assert.deepEqual(await mine(), ["Mine", "My words ", true]);
  for (const stop of ["max_tokens", "refusal"]) {
    state.stop = stop;
    assert.equal((await write()).events.at(-1)!.type, "error");
    assert.deepEqual(await mine(), ["Mine", "My words ", true]);
  }
  state.stop = "end_turn";
  state.parts = ["Subject: Only a subject"];
  assert.deepEqual((await write()).events.at(-1)!.type, "error");
  assert.deepEqual(await mine(), ["Mine", "My words ", true]);
  state.parts = ["Subject: New\n\nNew body"];
  await write();
  assert.deepEqual(await mine(), ["New", "New body", false]);
  assert.equal((await read()).drafts.length, 1);
  db.close();
});

test("a draft survives losing its reason, and goes when the person does", async () => {
  const { db, call, read, write } = await setup();
  await write();
  db.exec("DELETE FROM angles WHERE prospect_id = 1");
  assert.equal((await read()).drafts[0]!.angleId, null);
  await call("DELETE", "/prospects/1");
  assert.equal(db.prepare("SELECT count(*) AS n FROM drafts").get()!.n, 0);
  db.close();
});

test("cancelling at any moment frees the app and keeps the last draft", { timeout: 5000 }, async () => {
  const { db, state, call, read, write } = await setup();
  await write();
  const before = (await read()).drafts;
  for (const reads of [0, 1, 3]) {
    state.hold = new Promise(() => {});
    const response = await call("POST", "/prospects/1/drafts", { channel: "email" });
    const reader = response.body!.getReader();
    for (let i = 0; i < reads; i++) await reader.read();
    await new Promise((done) => setTimeout(done, 20)); // Let it pause between pieces.
    assert.equal((await call("POST", "/prospects/2/drafts", { channel: "email" })).status, 409);
    await reader.cancel();
    await new Promise((done) => setTimeout(done, 20));
    assert.deepEqual((await read()).drafts, before);
    state.hold = null;
    assert.deepEqual((await write("email", 2)).events.at(-1), { type: "done" }, `after ${reads} reads`);
  }
  db.close();
});

test("drafting needs a person, a reason, a channel and an approved voice", async () => {
  const { db, state, call, write } = await setup();
  assert.equal((await write("email", 99)).status, 404);
  assert.equal((await write("fax")).status, 400);
  db.exec("UPDATE angles SET chosen = 0");
  assert.equal((await write()).status, 400);
  assert.equal((await call("PUT", "/drafts/99", { subject: "", body: "x" })).status, 404);
  assert.equal((await call("PUT", "/drafts/1", { body: 5 })).status, 400);
  db.close();
  const silent = await setup({ voice: false });
  assert.equal((await silent.write()).status, 400);
  assert.equal(state.sent.length + silent.state.sent.length, 0);
  silent.db.close();
});

test("the note limit is a setting with sensible bounds", async () => {
  const { db, call } = await setup();
  const limit = async () => ((await (await call("GET", "/setup")).json()) as Setup).noteLimit;
  assert.equal(await limit(), 200);
  for (const bad of [0, 99, 1001, 200.5, "300", null]) {
    assert.equal((await call("PUT", "/note-limit", { limit: bad })).status, 400);
  }
  assert.equal((await call("PUT", "/note-limit", { limit: 300 })).status, 204);
  assert.equal(await limit(), 300);
  db.close();
});

test("logs never hold a draft or what it was made from", async () => {
  const { db, write } = await setup();
  await write();
  assert.ok(logs.length > 0);
  assert.doesNotMatch(logs.join("\n"), /Ana|biology|school|chat\?/i);
  db.close();
});

test("autosave waits for a pause, saves in order and keeps failed edits", async () => {
  const saved: string[] = [];
  const states: SaveState[] = [];
  let fail = false;
  const autosave = createAutosave<string>(
    async (value) => {
      if (fail) throw new Error("offline");
      await new Promise((done) => setTimeout(done, value === "ab" ? 15 : 1));
      saved.push(value);
    },
    (state) => states.push(state),
    5,
  );
  autosave.change("a");
  autosave.change("ab");
  void autosave.flush();
  autosave.change("abc");
  await autosave.flush();
  assert.deepEqual([saved.at(-1), states.at(-1)], ["abc", "saved"]);
  assert.ok(!saved.includes("a"));
  fail = true;
  autosave.change("abcd");
  await autosave.flush();
  assert.equal(states.at(-1), "failed");
  fail = false;
  await autosave.flush();
  assert.deepEqual([saved.at(-1), states.at(-1)], ["abcd", "saved"]);
});
