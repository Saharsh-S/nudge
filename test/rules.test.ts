// Tests for Spec 17: rules learned from repeated edits. Uses a pretend Claude.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "../server/app.ts";
import { exportAllData } from "../server/backups.ts";
import { openDatabase } from "../server/db.ts";
import { runInstantChecks } from "../server/draftChecks.ts";
import { readDrafts, saveWritten } from "../server/drafts.ts";
import type { Setup } from "../server/routes/samples.ts";
import type { RuleState } from "../server/ruleTypes.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-s17-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  for (const level of ["log", "error"] as const) mock.method(console, level, () => {});
});
afterEach(() => mock.restoreAll());

const WELL = "I hope you're well.";
type Raw = { text?: string; section?: string; channel?: string; sameAs?: number | null; examples: [number, string, string][] };
const rule = ({ text = `Never open with "I hope you're well"`, section = "avoid", channel = "all", sameAs = null, examples }: Raw) => ({
  text, section, channel, sameAs, examples: examples.map(([messageId, before, after]) => ({ messageId, before, after })),
});

let count = 0;
async function setup() {
  const db = openDatabase(path.join(dir, String(++count), "test.db"));
  const state = { asked: [] as any[], rules: [] as ReturnType<typeof rule>[] };
  const claude = new Anthropic({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (_url, init) => {
      const request = JSON.parse(String(init!.body));
      state.asked.push(request);
      if (!request.stream) {
        return Response.json({
          id: "m", type: "message", role: "assistant", model: "claude-opus-5-6", stop_sequence: null,
          content: [{ type: "text", text: JSON.stringify({ rules: state.rules }) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
        });
      }
      const line = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
      return new Response([
        line("message_start", { message: { id: "m", type: "message", role: "assistant", model: "claude-opus-5-6", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } }),
        line("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
        line("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Subject: Hi\n\nHey. Chat?" } }),
        line("content_block_stop", { index: 0 }),
        line("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } }),
        line("message_stop", {}),
      ].join(""), { headers: { "content-type": "text/event-stream" } });
    },
  });
  const app = createApp(db, claude);
  const call = async (method: string, url: string, body?: unknown) =>
    app.request(`/api${url}`, { method, headers: { host: "127.0.0.1:4317" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  /** Someone new, with a draft from Claude that the user changed and sent. Answers with the sent event's id. */
  const send = async (name: string, first: string, sent: string, channel: "email" | "linkedin_message" = "email") => {
    const id = Number(db.prepare("INSERT INTO prospects (name, role, company, source_text) VALUES (?, '', '', 'x')").run(name).lastInsertRowid);
    saveWritten(db, id, null, channel, { subject: "", body: first, kept: { subject: false, parts: [] }, instruction: "", stopped: false });
    const [draft] = readDrafts(db, id);
    const reply = (await (await call("POST", `/drafts/${draft!.id}/sent`, { subject: "", body: sent })).json()) as { eventId: number };
    return reply.eventId;
  };
  const read = async () => (await (await call("GET", "/rules")).json()) as RuleState;
  const find = async (...rules: ReturnType<typeof rule>[]) => {
    state.rules = rules;
    const response = await call("POST", "/rules/find");
    return { status: response.status, ...((await response.json()) as { found?: number }) };
  };
  await call("POST", "/privacy");
  await call("PUT", "/about-me", { text: "Studies biology" });
  db.exec("INSERT INTO profiles (status, traits) VALUES ('active', '[]')");
  return { db, state, call, send, read, find };
}
/** The same opening removed from three messages. */
async function three() {
  const made = await setup();
  const ids: number[] = [];
  for (const name of ["Ana", "Max", "Will"]) ids.push(await made.send(name, `Hi. ${WELL} Chat?`, "Hi. Chat?"));
  const examples = ids.map((id): [number, string, string] => [id, WELL, ""]);
  return { ...made, ids, examples };
}

test("the first draft is compared with what was sent, and unchanged messages are left out", async () => {
  const { db, send, read } = await setup();
  await send("Same", "Hey. Chat?", "Hey.  Chat?"); // Only spacing.
  const id = await send("Ana", "First words", "My words");
  // Later versions don't hide what the first draft got wrong.
  db.exec("INSERT INTO draft_versions (draft_id, author, subject, body, kept) SELECT max(id), 'ai', '', 'Second words', '{}' FROM drafts");
  assert.deepEqual((await read()).changes, [{ eventId: id, name: "Ana", channel: "email", first: "First words", sent: "My words" }]);
  db.close();
});

test("a rule needs three different messages that truly show it", async () => {
  const { db, find, read, examples, send, ids } = await three();
  const [a, b, c] = examples as [any, any, any];
  const once = await send("Kim", "Best wishes", "Cheers");
  for (const bad of [
    [a, b], // Only two.
    [a, a, a], // One message three times.
    [a, b, [once, "Best wishes", "Cheers"], [once, "Best wishes", "Cheers"]].slice(0, 2),
    [a, b, [999, WELL, ""]], // No such message.
    [a, b, [ids[2], "Never in the draft", ""]],
    [a, b, [ids[2], "Chat?", ""]], // Still there.
    [a, b, [ids[2], WELL, "Never sent"]],
    [a, b, [ids[2], "", "Chat?"]], // Not new.
    [a, b, [ids[2], "", ""]],
  ] as [number, string, string][][]) {
    assert.equal((await find(rule({ examples: bad }))).found, 0, JSON.stringify(bad));
  }
  // About a person, or about a channel the messages weren't in.
  assert.equal((await find(rule({ examples, text: "Mention Ana first" }))).found, 0);
  assert.equal((await find(rule({ examples, channel: "linkedin_message" }))).found, 0);
  assert.deepEqual((await read()).rules, []);
  // "will" is a word here, though one of them is called Will.
  assert.equal((await find(rule({ examples, text: "Say what you will ask, not that you hope they're well" }))).found, 1);
  assert.deepEqual((await read()).rules[0]!.examples.map(({ name, before, after }) => [name, before, after]), [["Ana", WELL, ""], ["Max", WELL, ""], ["Will", WELL, ""]]);
  db.close();
});

test("rejected rules aren't suggested again, in any wording", async () => {
  const { db, state, call, find, read, send, examples } = await three();
  await find(rule({ examples }));
  const [{ id }] = (await read()).rules as [RuleState["rules"][number]];
  await call("PUT", `/rules/${id}`, { status: "rejected" });
  assert.equal((await find(rule({ examples }))).found, 0);
  assert.equal((await find(rule({ examples, text: "Skip the pleasantries" }))).found, 0); // The same edits.
  // Claude is told, and the same edit in new messages doesn't bring it back either.
  const { decided } = JSON.parse(state.asked.at(-1).messages[0].content);
  assert.deepEqual(decided.map(({ id, turnedDown }: any) => [id, turnedDown]), [[id, true]]);
  const more: [number, string, string][] = [];
  for (const name of ["Kim", "Lee", "Bea"]) more.push([await send(name, `Hey. ${WELL} Coffee?`, "Hey. Coffee?"), WELL, ""]);
  assert.equal((await find(rule({ examples: more, text: "Leave out well-wishing" }))).found, 0);
  assert.equal((await find(rule({ examples: more, text: "Something else", sameAs: id }))).found, 0);
  // Something different still can be.
  const cheers: [number, string, string][] = [];
  for (const name of ["Joe", "Sue", "Tim"]) cheers.push([await send(name, "Hey. Best regards", "Hey. Cheers"), "Best regards", "Cheers"]);
  assert.equal((await find(rule({ examples: cheers, section: "openings", text: 'Sign off with "Cheers"' }))).found, 1);
  db.close();
});

test("only accepted rules reach new drafts and the avoid list, and each can be turned off", async () => {
  const { db, state, call, find, read, examples } = await three();
  db.exec("INSERT INTO angles (prospect_id, origin, point, chosen) VALUES (1, 'user', 'x', 1), (2, 'user', 'x', 1)");
  await find(rule({ examples }));
  const [{ id, text }] = (await read()).rules as [RuleState["rules"][number]];
  const used = async (channel = "email") => {
    const reply = await call("POST", "/prospects/1/drafts", { channel });
    await reply.text();
    const { system, messages } = state.asked.at(-1);
    const { rules } = JSON.parse(messages[0].content);
    assert.equal(/rules: corrections the user approved/.test(JSON.stringify(system)), rules !== undefined);
    return rules;
  };
  const avoid = async () => ((await (await call("GET", "/setup")).json()) as Setup).avoid;
  const set = async (update: object) => assert.equal((await call("PUT", `/rules/${id}`, update)).status, 204);

  assert.equal(await used(), undefined); // Suggested, but not decided.
  assert.deepEqual(await avoid(), []);
  await set({ status: "active" });
  assert.deepEqual(await used(), [text]);
  // The check catches it if a draft slips.
  const issues = runInstantChecks({
    channel: "email", draft: { subject: "", body: "Hey Ana, I hope you’re well. Up for a chat?" }, noteLimit: 200, personName: "Ana", avoid: await avoid(),
  });
  assert.deepEqual(issues.map(({ kind }) => kind), ["avoid"]);
  await set({ channel: "linkedin_message" });
  assert.equal(await used(), undefined);
  assert.deepEqual(await used("linkedin_message"), [text]);
  await set({ channel: null, text: "Never open with I hope you're well" });
  assert.deepEqual(await used(), ["Never open with I hope you're well"]);
  await set({ status: "off" });
  assert.equal(await used(), undefined);
  assert.deepEqual(await avoid(), []);
  for (const bad of [{}, { text: " " }, { status: "great" }, { channel: "fax" }]) {
    assert.equal((await call("PUT", `/rules/${id}`, bad)).status, 400);
  }
  assert.equal((await call("PUT", "/rules/99", { status: "off" })).status, 404);
  assert.match(JSON.stringify(exportAllData(db).rules), /Never open with/);
  // The profile itself is never touched.
  assert.equal(db.prepare("SELECT traits FROM profiles").get()!.traits, "[]");
  db.close();
});

test("unquoted rules work in the avoid check, without catching descriptions", () => {
  const caught = (text: string, body: string) =>
    runInstantChecks({ channel: "email", draft: { subject: "", body }, noteLimit: 200, personName: "", avoid: [{ channel: null, text }] })
      .some(({ kind }) => kind === "avoid");
  assert.ok(caught("Never open with I hope you're well", "I hope you're well. Chat?"));
  assert.ok(caught("Don't end with Best regards.", "Chat?\n\nBest regards"));
  assert.ok(!caught("Never open with I hope you're well", "Hey. Chat?"));
  assert.ok(!caught("Never open with a compliment", "What a compliment. Chat?"));
});

test("the blob mentions edits once there are enough, and can be told not now", async () => {
  const { db, call, find, read, examples } = await three();
  const step = async () => ((await (await call("GET", "/next-step")).json()) as { step: string }).step;
  assert.equal(await step(), "edits");
  assert.equal((await read()).fresh, 3);
  assert.equal((await call("POST", "/rules/later")).status, 204);
  assert.equal(await step(), "ready");
  await find(rule({ examples }));
  assert.equal(await step(), "edits"); // Waiting for a decision.
  await call("PUT", `/rules/${(await read()).rules[0]!.id}`, { status: "active" });
  assert.equal(await step(), "ready");

  // Deleting someone takes their words with them, but keeps what the user decided.
  await call("DELETE", "/prospects/1");
  const [kept] = (await read()).rules;
  assert.deepEqual([kept!.status, kept!.examples.length], ["active", 2]);
  db.close();
  const few = await setup();
  assert.equal((await few.find()).status, 400);
  assert.equal(few.state.asked.length, 0);
  few.db.close();
});

test("a message rated Sounds like me can become a sample, once", async () => {
  const { db, call, send } = await setup();
  const id = await send("Ana", "First", "Hey Ana, my own words");
  const save = async () => (await call("POST", `/trial/events/${id}/sample`)).status;
  assert.equal(await save(), 409); // Not rated yet.
  await call("PUT", `/trial/events/${id}/feedback`, { rating: "close" });
  assert.equal(await save(), 409);
  await call("PUT", `/trial/events/${id}/feedback`, { rating: "sounds_like_me" });
  assert.deepEqual([await save(), await save()], [204, 204]);
  assert.deepEqual({ ...db.prepare("SELECT channel, text, count(*) AS n FROM samples").get() }, { channel: "email", text: "Hey Ana, my own words", n: 1 });
  assert.equal(readDrafts(db, 1)[0]!.sent!.savedAsSample, true);
  await call("DELETE", "/samples/1");
  assert.equal(readDrafts(db, 1)[0]!.sent!.savedAsSample, false);
  assert.equal((await call("POST", "/trial/events/99/sample")).status, 409);
  db.close();
});
