// Uses a pretend Claude, so nothing here costs money.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { serve } from "@hono/node-server";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/db.ts";
import type { ProfileState, Trait } from "../server/profileTypes.ts";
import { confidence } from "../server/profileTypes.ts";
import { containsQuote } from "../server/quotes.ts";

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

type Raw = { section: string; channel: string; text: string; evidence: { sampleId: number; quote: string }[] };
const trait = (text: string, evidence: [number, string][], channel = "all"): Raw => ({
  section: "openings",
  channel,
  text,
  evidence: evidence.map(([sampleId, quote]) => ({ sampleId, quote })),
});

const SAMPLES = [
  ["email", "Hey Sam,\nLoved your talk.\nCheers, Jo"],
  ["email", "Hey Lee,\nQuick question for you.\nCheers, Jo"],
  ["email", "Hey Ana,\nUp for a coffee?\nThanks, Jo"],
  ["email", "Hey Max, it’s been a while"],
  ["linkedin_note", "Hey Kim, saw your post"],
] as const;

let count = 0;
async function setup({ samples = SAMPLES as readonly (readonly [string, string])[], accept = true } = {}) {
  const db = openDatabase(path.join(dir, String(++count), "test.db"));
  const state = {
    sent: [] as any[],
    reply: { traits: [] } as unknown,
    stop: "end_turn",
    before: async (_signal?: AbortSignal | null) => {},
  };
  const claude = new Anthropic({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (_url, init) => {
      state.sent.push(JSON.parse(String(init!.body)));
      await state.before(init!.signal);
      const text = typeof state.reply === "string" ? state.reply : JSON.stringify(state.reply);
      return Response.json({
        id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", stop_sequence: null,
        content: [{ type: "text", text }], stop_reason: state.stop, usage: { input_tokens: 1, output_tokens: 2 },
      });
    },
  });
  const app = createApp(db, claude);
  const call = (method: string, url: string, body?: unknown) =>
    app.request(`/api${url}`, {
      method,
      headers: { host: "127.0.0.1:4317" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const read = async () => (await (await call("GET", "/profile")).json()) as ProfileState;
  const learn = async (...traits: Raw[]) => {
    state.reply = { traits };
    const response = await call("POST", "/profile/learn");
    return { status: response.status, body: await response.json() };
  };
  const decide = (profile: { id: number }, target: Trait, body: object) =>
    call("PUT", `/profile/${profile.id}/traits/${target.id}`, body);
  const approve = (id: number) => call("POST", `/profile/${id}/approve`);
  if (accept) await call("POST", "/privacy");
  for (const [channel, text] of samples) await call("POST", "/samples", { channel, texts: [text] });
  return { db, app, state, call, read, learn, decide, approve };
}

const HEY: [number, string][] = [[1, "Hey Sam,"], [2, "Hey Lee,"], [3, "Hey Ana,"]];

test("quotes must really appear, allowing only for spacing and curly quotes", () => {
  assert.ok(containsQuote("It’s been\n  a while", "It's been a while"));
  assert.ok(!containsQuote("It's been a while", "It was a while"));
  assert.ok(!containsQuote("anything", "  "));
});

test("only traits with true quotes are kept", async () => {
  const { db, read, learn } = await setup();
  await learn(
    trait("Kept", [[1, "Hey Sam, Loved your talk."], [1, "Cheers, Jo"], [2, "Never written"], [99, "Hey"]]),
    trait("Invented", [[1, "Dear Sir or Madam"]]),
    trait("No proof", []),
    trait("Quote from another sample", [[1, "Hey Lee,"]]),
  );
  const { draft } = await read();
  assert.deepEqual(draft!.traits.map(({ text }) => text), ["Kept"]);
  assert.deepEqual(draft!.traits[0]!.evidence, [{ sampleId: 1, quote: "Hey Sam, Loved your talk." }]);
  assert.equal(draft!.traits[0]!.outOf, 5);
  assert.equal(draft!.traits[0]!.status, "pending");
  db.close();
});

test("confidence comes from the number of samples", () => {
  const make = (seen: number, outOf: number) =>
    confidence({ evidence: Array.from({ length: seen }, (_, sampleId) => ({ sampleId, quote: "x" })), outOf } as Trait);
  assert.deepEqual([make(1, 5), make(2, 5), make(3, 5), make(3, 20), make(12, 20)], ["low", "medium", "high", "medium", "high"]);
});

test("channel notes need enough samples from that channel", async () => {
  const { db, read, learn } = await setup();
  await learn(
    trait("Too thin", [[5, "Hey Kim,"]], "linkedin_note"),
    trait("Wrong channel", [[5, "Hey Kim,"]], "email"),
    trait("Fine", HEY, "email"),
  );
  const { draft } = await read();
  assert.deepEqual(draft!.traits.map(({ text, outOf }) => [text, outOf]), [["Fine", 4]]);
  db.close();
});

test("a new analysis waits for approval, and corrections survive it", async () => {
  const { db, state, read, learn, decide, approve, call } = await setup();
  await learn(trait("Good", HEY), trait("Close", HEY), trait("Wrong", HEY), trait("Undecided", HEY));
  const first = (await read()).draft!;
  assert.equal((await approve(first.id)).status, 409); // Nothing confirmed yet.
  await decide(first, first.traits[0]!, { status: "confirmed" });
  await decide(first, first.traits[1]!, { text: "My own words" });
  await decide(first, first.traits[2]!, { status: "rejected" });
  assert.equal((await approve(first.id)).status, 204);

  await learn(trait("good", HEY), trait("wrong", HEY), trait("New", HEY));
  const { active, draft } = await read();
  assert.equal(active!.id, first.id); // Still the approved one.
  assert.deepEqual(draft!.traits.map(({ text, status }) => [text, status]), [
    ["Good", "confirmed"],
    ["My own words", "edited"],
    ["Wrong", "rejected"],
    ["New", "pending"],
  ]);
  const { decisions } = JSON.parse(state.sent.at(-1).messages[0].content);
  assert.deepEqual(decisions.confirmed.map((item: Trait) => item.text), ["Good", "My own words"]);
  assert.deepEqual(decisions.rejected.map((item: Trait) => item.text), ["Wrong"]);

  // The old version is kept and can be restored.
  await approve(draft!.id);
  assert.deepEqual((await read()).archived.map(({ id, used }) => [id, used]), [[first.id, 2]]);
  assert.equal((await call("POST", `/profile/${first.id}/restore`)).status, 204);
  const restored = await read();
  assert.equal(restored.active!.id, first.id);
  assert.deepEqual(restored.archived.map(({ id }) => id), [draft!.id]);

  await call("DELETE", "/profile");
  assert.deepEqual(await read(), { draft: null, active: null, archived: [] });
  db.close();
});

test("discarding a draft leaves the active profile alone", async () => {
  const { db, read, learn, decide, approve, call } = await setup();
  await learn(trait("Good", HEY));
  const { draft } = await read();
  await decide(draft!, draft!.traits[0]!, { status: "confirmed" });
  await approve(draft!.id);
  await learn(trait("New", HEY));
  await call("DELETE", "/profile/draft");
  const state = await read();
  assert.equal(state.draft, null);
  assert.equal(state.active!.id, draft!.id);
  db.close();
});

test("editing or deleting a sample removes its words from every version", async () => {
  const { db, read, learn, decide, approve, call } = await setup();
  await learn(trait("Good", HEY));
  const { draft } = await read();
  await decide(draft!, draft!.traits[0]!, { status: "confirmed" });
  await approve(draft!.id);
  await call("DELETE", "/samples/1");
  await call("PUT", "/samples/2", { channel: "email", text: "Rewritten" });
  assert.deepEqual((await read()).active!.traits[0]!.evidence, [{ sampleId: 3, quote: "Hey Ana," }]);
  assert.ok(!fs.readFileSync(path.join(dir, String(count), "test.db")).includes("Hey Sam,"));
  db.close();
});

test("a sample deleted during the analysis is not quoted", async () => {
  const { db, state, read, learn, call } = await setup();
  state.before = async () => void (await call("DELETE", "/samples/1"));
  await learn(trait("Good", HEY));
  assert.deepEqual((await read()).draft!.traits[0]!.evidence.map(({ sampleId }) => sampleId), [2, 3]);
  db.close();
});

test("nothing is sent without consent or enough samples", async () => {
  const noConsent = await setup({ accept: false });
  assert.equal((await noConsent.learn()).status, 400);
  const tooFew = await setup({ samples: SAMPLES.slice(0, 4) });
  assert.equal((await tooFew.learn()).status, 400);
  assert.equal(noConsent.state.sent.length + tooFew.state.sent.length, 0);
  noConsent.db.close();
  tooFew.db.close();
});

test("bad replies are explained and never saved", async () => {
  const { db, state, call, read, learn } = await setup();
  for (const [reply, stop, code] of [
    ["{ not json", "end_turn", "invalid"],
    [{ traits: [{ section: "made-up" }] }, "end_turn", "invalid"],
    [{ traits: [] }, "schema_enforcement_failed", "invalid"],
    ['{"traits": [', "max_tokens", "cut_off"],
    ["", "refusal", "refused"],
  ] as const) {
    Object.assign(state, { reply, stop });
    const body = (await (await call("POST", "/profile/learn")).json()) as { code: string };
    assert.equal(body.code, code);
  }
  state.stop = "end_turn";
  assert.equal((await learn(trait("Invented", [[1, "nope"]]))).status, 422);
  assert.equal((await read()).draft, null);
  assert.ok(!logs.join("\n").includes("Hey Sam"));
  db.close();
});

test("Cancel stops the request to Claude and allows another try", { timeout: 5000 }, async () => {
  const { db, app, state, read, learn } = await setup();
  let started!: () => void;
  const running = new Promise<void>((resolve) => (started = resolve));
  const cancelled = new Promise<void>((resolve) => {
    state.before = (signal) =>
      new Promise((_, reject) => {
        signal!.addEventListener("abort", () => {
          resolve();
          reject(new DOMException("Aborted", "AbortError"));
        });
        started();
      });
  });
  const server = serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      app.fetch(
        new Request("http://127.0.0.1:4317/api/profile/learn", {
          method: "POST",
          headers: { host: "127.0.0.1:4317" },
          signal: request.signal,
        }),
      ),
  }) as http.Server;
  await new Promise((done) => server.once("listening", done));
  const browser = new AbortController();
  const response = fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, {
    method: "POST",
    signal: browser.signal,
  });
  await running;
  assert.equal((await learn()).status, 409); // One at a time.
  browser.abort();
  await assert.rejects(response);
  await cancelled;
  server.close();
  await new Promise((done) => setTimeout(done, 20));
  assert.equal((await read()).draft, null);
  state.before = async () => {};
  assert.equal((await learn(trait("Good", HEY))).status, 200);
  db.close();
});

test("the export holds only approved points", async () => {
  const { db, read, learn, decide, approve, call } = await setup();
  assert.equal((await call("GET", "/profile/export")).status, 404);
  await learn(trait("Good", HEY), trait("Email habit", HEY, "email"), trait("Undecided", HEY));
  const draft = (await read()).draft!;
  for (const item of draft.traits.slice(0, 2)) await decide(draft, item, { status: "confirmed" });
  await approve(draft.id);
  const response = await call("GET", "/profile/export");
  const text = await response.text();
  assert.match(response.headers.get("content-disposition")!, /my-voice-profile\.md/);
  assert.match(text, /## Openings and sign-offs\n\n- Good\n {2}- Example: "Hey Sam," \(3 of 5 samples, high confidence\)/);
  assert.match(text, /## Only for: Email\n\n- Email habit/);
  assert.ok(!text.includes("Undecided"));
  db.close();
});
