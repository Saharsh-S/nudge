// Uses a pretend Claude, so nothing here costs money.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "../server/app.ts";
import { migrate, openDatabase } from "../server/db.ts";
import { pickSamples, readDrafts } from "../server/drafts.ts";
import { type DraftEvent, splitDraft } from "../server/draftTypes.ts";
import { hideOwnWords, ownSpans, restoreOwnWords, sentences } from "../server/ownWords.ts";
import type { Prospect } from "../server/prospectTypes.ts";
import type { Setup } from "../server/routes/samples.ts";
import { createActiveTimer } from "../web/src/activeTime.ts";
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
  const write = async (channel = "email", id = 1, more: object = {}) => {
    const response = await call("POST", `/prospects/${id}/drafts`, { channel, ...more });
    const text = await response.text();
    return { status: response.status, events: response.ok ? text.trim().split("\n").map((l) => JSON.parse(l) as DraftEvent) : [] };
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
  assert.equal(events[0]!.type, "draft");
  assert.deepEqual(events.at(-1), { type: "done" });
  state.parts = ["Hey Ana, ", "chat?"];
  await write("linkedin_note");
  await write("linkedin_message");
  db.close();

  // As after a restart.
  const again = openDatabase(file);
  const saved = again.prepare("SELECT channel, subject, body, angle_id FROM drafts ORDER BY id").all().map((row) => Object.values(row));
  assert.deepEqual(saved, [
    ["email", "School streets", "Hey Ana,\nUp for a chat?", 1],
    ["linkedin_note", "", "Hey Ana, chat?", 1],
    ["linkedin_message", "", "Hey Ana, chat?", 1],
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
    const [{ subject, body, versionId, versions }] = (await read()).drafts as [Prospect["drafts"][number]];
    return [subject, body, body !== versions.find(({ id }) => id === versionId)!.body];
  };
  assert.deepEqual(await mine(), ["Mine", "My words ", true]);
  for (const stop of ["max_tokens", "refusal"]) {
    state.stop = stop;
    assert.equal((await write("email", 1, { keep: false })).events.at(-1)!.type, "error");
    assert.deepEqual(await mine(), ["Mine", "My words ", true]);
  }
  state.stop = "end_turn";
  state.parts = ["Subject: Only a subject"];
  assert.deepEqual((await write("email", 1, { keep: false })).events.at(-1)!.type, "error");
  assert.deepEqual(await mine(), ["Mine", "My words ", true]);
  state.parts = ["Subject: New\n\nNew body"];
  await write("email", 1, { keep: false });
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

// ---------- Stop and correct ----------

const BODY = "Hey Ana,\n\nI saw your school streets work. It looks great! Up for a chat?\n\nThanks,\nJo";
/** A person with a finished email, ready to be changed. */
async function drafted() {
  const made = await setup();
  const { state, read, call, write } = made;
  state.parts = [`Subject: Streets\n\n${BODY}`];
  await write();
  const draft = async () => (await read()).drafts[0]!;
  const type = async (body: string, subject = "Streets") =>
    assert.equal((await call("PUT", `/drafts/${(await draft()).id}`, { subject, body })).status, 204);
  const reply = (...parts: string[]) => void (state.parts = parts);
  return { ...made, draft, type, reply };
}

test("only sentences the user typed or changed count as theirs", () => {
  const base = { subject: "", body: BODY, kept: { subject: false, parts: [] } };
  const own = (body: string, from: Parameters<typeof ownSpans>[1] = base) => ownSpans(body, from).map(({ start, end }) => body.slice(start, end));
  assert.deepEqual(sentences(BODY).map(({ text }) => text), [
    "Hey Ana,", "I saw your school streets work.", "It looks great!", "Up for a chat?", "Thanks,", "Jo",
  ]);
  assert.deepEqual(own(BODY), []);
  assert.deepEqual(own(BODY.replace("great!", "great. I bike too.")), ["It looks great.", "I bike too."]);
  assert.deepEqual(own(`${BODY}\nThanks,`), ["Thanks,"]); // A repeated line is new too.
  assert.deepEqual(own(BODY, { ...base, kept: { subject: false, parts: ["Jo"] } }), ["Jo"]);
  assert.deepEqual(own("One. Two.", { ...base, body: "One. Two.", kept: { subject: true, parts: null } }), ["One.", "Two."]);
});

test("hidden words come back exactly, even while arriving", () => {
  const body = "A one.  Mine  here…\r\nMine too. B two.";
  const spans = [{ start: 8, end: 19 }, { start: 21, end: 30 }];
  const { text, parts } = hideOwnWords(body, spans);
  assert.deepEqual([text, parts], ["A one.  [[KEEP_1]] B two.", ["Mine  here…\r\nMine too."]]);
  assert.equal(restoreOwnWords(text, parts).body, body);
  for (let i = 0; i <= text.length; i++) {
    const partial = restoreOwnWords(text.slice(0, i), parts).body;
    assert.ok(body.startsWith(partial), `${i}: ${partial}`);
  }
  const odd = restoreOwnWords("[[KEEP_1]] [[KEEP_1]] [[KEEP_9]]", ["x", "y"]);
  assert.deepEqual([odd.body.trim(), odd.missing], ["x", ["y"]]);
});

test("a full rewrite keeps typed words exactly, again and again", async () => {
  const { db, state, draft, type, reply, write, lastSent } = await drafted();
  const mine = "I’m  building a bike — map!!";
  await type(BODY.replace("It looks great!", mine), "My subject");
  for (const words of ["Short one.", "Shorter still."]) {
    reply("Subject: Changed\n\nHey Ana,\n\n", `${words} [[KE`, "EP_1]] Chat?");
    await write("email", 1, { instruction: "Shorter" });
    const { subject, body } = await draft();
    assert.deepEqual([subject, body], ["My subject", `Hey Ana,\n\n${words} ${mine} Chat?`]);
  }
  assert.ok(!JSON.stringify(lastSent().draft).includes("building"));
  assert.deepEqual(lastSent().keep, [mine]);
  assert.match(state.sent.at(-1).system, /KEEP_1/);

  // A reply that loses them is refused.
  reply("Subject: S\n\nNo marker here.");
  const before = await draft();
  assert.equal((await write("email", 1, { instruction: "Shorter" })).events.at(-1)!.type, "error");
  assert.deepEqual(await draft(), before);

  // Unless the user chooses otherwise.
  await write("email", 1, { instruction: "Shorter", keep: false });
  assert.deepEqual([(await draft()).subject, (await draft()).body], ["S", "No marker here."]);
  await type("All mine now.");
  assert.equal((await write("email", 1, { instruction: "Shorter" })).status, 422);
  db.close();
});

test("rewriting a selection leaves every other character the same", async () => {
  const { db, draft, type, reply, write, lastSent } = await drafted();
  const odd = "  Hey Ana,\n\n\tI  bike “daily”.  It looks great!  Up for a chat?\n\n\n— Jo  ";
  await type(odd);
  for (const text of ["looks", "It NEW TEXT great!", "Hey Ana,\n\n\tI  bike", "— Jo"]) {
    const now = (await draft()).body;
    const at = now.indexOf(text);
    // As the text box reports it, with loose spaces at the edges.
    const start = Math.max(0, at - 1);
    const from = now.slice(start, at).trim() ? at : start;
    reply("\n NEW", " TEXT \n");
    const selection = { start: from, end: at + text.length, text };
    assert.deepEqual((await write("email", 1, { instruction: "More casual", selection })).events.at(-1), { type: "done" });
    assert.equal((await draft()).body, `${now.slice(0, at)}NEW TEXT${now.slice(at + text.length)}`);
    assert.equal(lastSent().selected.before, now.slice(0, at));
    assert.equal((await draft()).subject, "Streets");
  }
  db.close();
});

test("words typed outside a rewritten selection stay protected", async () => {
  const { db, draft, type, reply, write, lastSent } = await drafted();
  await type(BODY.replace("Up for a chat?", "Mine stays. Up for a chat?"));
  const { body } = await draft();
  const text = "It looks great!";
  const start = body.indexOf(text);
  reply("It is a lot better than before!");
  await write("email", 1, { instruction: "x", selection: { start, end: start + text.length, text } });
  reply("Subject: S\n\nHi. [[KEEP_1]]");
  await write("email", 1, { instruction: "Shorter" });
  assert.deepEqual(lastSent().keep, ["Mine stays."]);
  assert.equal((await draft()).body, "Hi. Mine stays.");
  db.close();
});

test("a selection must still match, and needs an instruction", async () => {
  const { db, state, write } = await drafted();
  const sent = state.sent.length;
  assert.equal((await write("email", 1, { instruction: "x", selection: { start: 0, end: 3, text: "Yo!" } })).status, 409);
  assert.equal((await write("email", 1, { instruction: "x", selection: { start: 0, end: 9999, text: "Hey" } })).status, 409);
  assert.equal((await write("email", 1, { selection: { start: 0, end: 3, text: "Hey" } })).status, 400);
  assert.equal(state.sent.length, sent);
  db.close();
});

test("the saved text about a person is sent only for a typed request", async () => {
  const { db, reply, write, lastSent } = await drafted();
  reply("Subject: S\n\nHi.");
  for (const instruction of ["Shorter", "Finish it", ""]) {
    await write("email", 1, { instruction });
    assert.equal(lastSent().source, undefined, instruction);
  }
  await write("email", 1, { instruction: "Mention the robotics project" });
  assert.equal(lastSent().source, "WHOLE PROFILE TEXT");
  assert.equal(lastSent().instruction, "Mention the robotics project");
  db.close();
});

/** Starts writing, waits for the first words, and holds the rest back. */
async function startWriting({ state, call }: Awaited<ReturnType<typeof setup>>, parts: string[], more: object = {}) {
  state.parts = parts;
  state.hold = new Promise(() => {});
  const response = await call("POST", "/prospects/1/drafts", { channel: "email", ...more });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  await reader.read();
  await new Promise((done) => setTimeout(done, 20));
  return {
    async stop() {
      assert.equal((await call("POST", "/drafts/stop")).status, 204);
      let rest = "";
      for (let part = await reader.read(); !part.done; part = await reader.read()) rest += part.value;
      state.hold = null;
      return JSON.parse(rest.trim().split("\n").at(-1)!) as DraftEvent;
    },
  };
}

test("stop, redirect and continue work in one flow", { timeout: 5000 }, async () => {
  const made = await setup();
  const { db, state, read, write, lastSent } = made;
  const writing = await startWriting(made, ["Subject: Streets\n\nHey Ana,\n\nI saw your"]);
  assert.deepEqual(await writing.stop(), { type: "done" });
  let [draft] = (await read()).drafts;
  assert.deepEqual([draft!.body, draft!.versions.at(-1)!.stopped], ["Hey Ana,\n\nI saw your", true]);

  state.parts = ["Subject: Robots\n\nHey Ana,\n\nYour robots!"];
  await write("email", 1, { instruction: "mention the robotics project instead" });
  assert.equal(lastSent().unfinished, true);
  assert.equal(lastSent().draft.body, "Hey Ana,\n\nI saw your");
  [draft] = (await read()).drafts;
  assert.deepEqual(draft!.versions.map(({ instruction, stopped }) => [instruction, stopped]), [
    ["", true],
    ["mention the robotics project instead", false],
  ]);
  db.close();
});

test("stopping never loses typed words or the last draft", { timeout: 5000 }, async () => {
  const made = await drafted();
  const { db, draft, type } = made;
  await type(BODY.replace("It looks great!", "Mine stays."));
  // Before Claude reached them, they're added at the end, and stay protected.
  let writing = await startWriting(made, ["Subject: S\n\nHey, sho"], { instruction: "Shorter" });
  await writing.stop();
  assert.equal((await draft()).body, "Hey, sho\n\nMine stays.");
  assert.deepEqual((await draft()).versions.at(-1)!.kept.parts, ["Mine stays."]);
  // With no words yet, or halfway through one part, nothing changes.
  const before = await draft();
  writing = await startWriting(made, ["Subject: S\n"], { instruction: "Shorter" });
  assert.deepEqual(await writing.stop(), { type: "done" });
  writing = await startWriting(made, ["Hal"], { instruction: "x", selection: { start: 0, end: 4, text: "Hey," } });
  assert.deepEqual(await writing.stop(), { type: "done" });
  assert.deepEqual(await draft(), before);
  assert.equal((await made.call("POST", "/drafts/stop")).status, 204); // Nothing to stop is fine.
  db.close();
});

test("any earlier version can be restored, and edits become versions", async () => {
  const { db, call, draft, type, reply, write } = await drafted();
  await type("My edit.");
  reply("Subject: S2\n\nSecond.");
  await write("email", 1, { keep: false, instruction: "Less generic" });
  const all = await draft();
  assert.deepEqual(all.versions.map(({ author, instruction, body }) => [author, instruction, body]), [
    ["ai", "", BODY], ["user", "", "My edit."], ["ai", "Less generic", "Second."],
  ]);
  await type("Second, edited.");
  for (const version of all.versions) {
    const response = await call("POST", `/drafts/${all.id}/restore`, { versionId: version.id });
    assert.equal(response.status, 200);
    const { subject, body, versionId } = await draft();
    assert.deepEqual([subject, body, versionId], [version.subject, version.body, version.id]);
  }
  assert.equal((await draft()).versions.at(-1)!.body, "Second, edited.");
  assert.equal((await draft()).versions.length, 4); // Looking around adds nothing.
  assert.equal((await call("POST", `/drafts/${all.id}/restore`, { versionId: 999 })).status, 404);
  // Restored words that were the user's are still protected.
  await call("POST", `/drafts/${all.id}/restore`, { versionId: all.versions[1]!.id });
  assert.equal((await write("email", 1, { instruction: "Shorter" })).status, 422);
  db.close();
});

test("drafts from before versions existed are kept, with edits protected", () => {
  const folder = path.join(dir, "upgrade");
  const old = path.join(folder, "migrations");
  fs.mkdirSync(old, { recursive: true });
  const real = path.resolve(import.meta.dirname, "../server/migrations");
  for (const name of fs.readdirSync(real)) if (name < "006") fs.copyFileSync(path.join(real, name), path.join(old, name));
  const file = path.join(folder, "test.db");
  const before = new DatabaseSync(file);
  migrate(before, old);
  before.exec(`INSERT INTO prospects (name, role, company, source_text) VALUES ('Ana', '', '', 'x');
    INSERT INTO drafts (prospect_id, channel, subject, body, edited) VALUES (1, 'email', 'S', 'Mine.', 1), (1, 'linkedin_note', '', 'Theirs.', 0)`);
  before.close();
  const db = openDatabase(file);
  const found = readDrafts(db, 1).map((draft) => [draft.body, draft.versions.length, draft.versions[0]!.kept.parts, draft.versionId === draft.versions[0]!.id]);
  assert.deepEqual(found.sort(), [["Mine.", 1, null, true], ["Theirs.", 1, [], true]]);
  db.close();
});

test("active time leaves out idle time", async () => {
  const timer = createActiveTimer();
  timer.note(0);
  timer.note(30_000);
  assert.equal(timer.take(30_000), 30);
  timer.note(10 * 60_000); // Counts one minute of a long gap, then nothing.
  assert.equal(timer.take(10 * 60_000), 60);
  assert.equal(timer.take(10 * 60_000 + 20_000), 20);
  timer.pause(10 * 60_000 + 25_000);
  assert.equal(timer.take(30 * 60_000), 5);
  timer.note(60 * 60_000);
  assert.equal(timer.take(60 * 60_000 + 1500), 1);
  assert.equal(timer.take(60 * 60_000 + 2000), 1); // Part seconds carry over.

  const { db, call, draft } = await drafted();
  const { id } = await draft();
  for (const seconds of [15, 20]) assert.equal((await call("POST", `/drafts/${id}/time`, { seconds })).status, 204);
  assert.equal(db.prepare("SELECT active_seconds AS n FROM drafts").get()!.n, 35);
  assert.equal((await call("POST", `/drafts/${id}/time`, { seconds: -5 })).status, 400);
  assert.equal((await call("POST", "/drafts/99/time", { seconds: 5 })).status, 404);
  db.close();
});
