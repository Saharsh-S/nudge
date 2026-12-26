// Tests for Spec 09: Stop and correct. Uses a pretend Claude, so nothing costs money.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import type { AiEvent } from "../server/ai/events.ts";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/db.ts";
import {
  type Draft,
  findProtectedLines,
  preserveProtectedLines,
  replaceSelection,
} from "../server/draftTypes.ts";
import type { Prospect } from "../server/prospectTypes.ts";
import { createActiveTimer, formatActiveTime, IDLE_LIMIT_MS } from "../web/src/activeTime.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-s09-"));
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
];

let count = 0;
async function setup() {
  const file = path.join(dir, String(++count), "test.db");
  const db = openDatabase(file);
  const state = {
    sent: [] as any[],
    parts: ["Subject: School streets\n\nHey Ana,\nI saw your school streets work.\nUp for a quick 15-min chat?\nThanks,\nJo"],
    stop: "end_turn",
    hold: null as Promise<void> | null,
  };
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
          stream.enqueue(
            line("message_start", {
              message: {
                id: "msg_s09",
                type: "message",
                role: "assistant",
                model: "claude-opus-5-6",
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 1, output_tokens: 0 },
              },
            }),
          );
          stream.enqueue(line("content_block_start", { index: 0, content_block: { type: "text", text: "" } }));
          for (const text of parts) {
            stream.enqueue(line("content_block_delta", { index: 0, delta: { type: "text_delta", text } }));
          }
          if (hold) await hold;
          if (init!.signal!.aborted) return;
          stream.enqueue(line("content_block_stop", { index: 0 }));
          stream.enqueue(
            line("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 4 } }),
          );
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
  const parseStream = async (response: Response) => {
    const text = await response.text();
    return {
      status: response.status,
      events: response.ok ? text.trim().split("\n").map((l) => JSON.parse(l) as AiEvent) : [],
    };
  };
  const lastSent = () => JSON.parse(state.sent.at(-1).messages[0].content);

  await call("POST", "/privacy");
  await call("PUT", "/about-me", { text: "Studies biology and builds small robotics kits" });
  await call("POST", "/samples", { channel: "email", texts: ["Hey Sam, quick question — free for 15 min?"] });
  db.prepare("INSERT INTO profiles (status, traits) VALUES ('active', ?)").run(JSON.stringify(TRAITS));
  db.prepare("INSERT INTO prospects (name, role, company, source_text) VALUES ('Ana', 'Planner', 'Porto', 'Led twelve school streets')").run();
  db.prepare("INSERT INTO angles (prospect_id, origin, point, why, quote, chosen) VALUES (1, 'ai', 'Ask about school streets', 'Concrete project', 'Led twelve school streets', 1)").run();

  return { db, file, state, call, read, parseStream, lastSent };
}

test("stop, redirect and continue works in one flow and keeps history", async () => {
  const { db, file, state, call, read, parseStream, lastSent } = await setup();

  // 1. Start a draft, stop after the first sentence arrives, and keep the partial text.
  state.parts = ["Subject: School streets\n\nHey Ana,\nI saw your school streets work."];
  state.hold = new Promise(() => {});
  const started = await call("POST", "/prospects/1/drafts", { channel: "email" });
  const reader = started.body!.getReader();
  const firstChunk = await reader.read();
  assert.ok(!firstChunk.done);
  await reader.cancel();
  await new Promise((done) => setTimeout(done, 25));

  const partialRes = await call("POST", "/prospects/1/drafts/partial", {
    channel: "email",
    subject: "School streets",
    body: "Hey Ana,\nI saw your school streets work.",
    instruction: "Stopped early",
  });
  assert.equal(partialRes.status, 200);
  const partialDraft = (await partialRes.json()) as Draft;
  assert.equal(partialDraft.body, "Hey Ana,\nI saw your school streets work.");
  assert.equal(partialDraft.versions.length, 1);
  assert.equal(partialDraft.versions[0]!.instruction, "Stopped early");

  // 2. Redirect & continue from the partial draft with a new direction.
  state.hold = null;
  state.parts = [
    "Subject: School streets + robotics\n\nHey Ana,\nI saw your school streets work — I've been building a street-sensing robotics project and would love a 15-minute chat.\nThanks,\nJo",
  ];
  const continued = await parseStream(
    await call("POST", "/prospects/1/drafts", {
      channel: "email",
      mode: "continue",
      instruction: "mention the robotics project instead",
      current: { subject: partialDraft.subject, body: partialDraft.body },
    }),
  );
  assert.equal(continued.status, 200);
  assert.deepEqual(continued.events.at(-1), { type: "done" });

  // Claude received the stopped text + instruction.
  assert.equal(lastSent().instruction, "mention the robotics project instead");
  assert.equal(lastSent().current.body, "Hey Ana,\nI saw your school streets work.");

  const [draft] = (await read()).drafts;
  assert.ok(draft!.body.includes("robotics project"));
  assert.equal(draft!.versions.length, 2);
  assert.deepEqual(
    draft!.versions.map((v) => v.instruction),
    ["Stopped early", "mention the robotics project instead"],
  );
  db.close();

  // Survives restart.
  const reopened = openDatabase(file);
  const rows = reopened.prepare("SELECT instruction FROM draft_versions ORDER BY id").all();
  assert.equal(rows.length, 2);
  reopened.close();
});

test("rewriting a selection leaves all other text exactly the same", async () => {
  // Pure splice invariant across edge cases.
  const sample = "Hey Ana,\n\nSentence one stays intact. Sentence two gets rewritten. Sentence three stays intact!\n\nThanks,\nJo";
  const target = "Sentence two gets rewritten.";
  const start = sample.indexOf(target);
  const end = start + target.length;
  const spliced = replaceSelection(sample, { start, end }, "A punchier second sentence.");
  assert.equal(spliced.slice(0, start), sample.slice(0, start));
  assert.equal(spliced.slice(spliced.length - (sample.length - end)), sample.slice(end));

  // Full end-to-end HTTP selection rewrite test.
  const { db, state, call, read, parseStream, lastSent } = await setup();
  state.parts = [`Subject: Quick question\n\n${sample}`];
  await parseStream(await call("POST", "/prospects/1/drafts", { channel: "email" }));
  const [draft] = (await read()).drafts;

  const before = draft!.body.slice(0, start);
  const after = draft!.body.slice(end);
  state.parts = ["Here is the ", "tighter middle sentence."];

  const res = await parseStream(
    await call("POST", `/drafts/${draft!.id}/rewrite-selection`, {
      start,
      end,
      instruction: "Make just this sentence punchier",
      label: "Selection: Shorter",
      subject: draft!.subject,
      body: draft!.body,
    }),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(res.events.at(-1), { type: "done" });

  // Verify Claude got exact before/selected/after context.
  assert.equal(lastSent().before, before);
  assert.equal(lastSent().selected, target);
  assert.equal(lastSent().after, after);

  // Verify saved draft kept subject, before, and after byte-for-byte identical.
  const [updated] = (await read()).drafts;
  assert.equal(updated!.subject, "Quick question");
  assert.ok(updated!.body.startsWith(before));
  assert.ok(updated!.body.endsWith(after));
  assert.equal(updated!.body, `${before}Here is the tighter middle sentence.${after}`);
  assert.equal(updated!.versions.at(-1)!.instruction, "Selection: Shorter");

  // Reject invalid selection ranges cleanly.
  assert.equal(
    (
      await call("POST", `/drafts/${draft!.id}/rewrite-selection`, {
        start: 10,
        end: 10,
        instruction: "Shorter",
        subject: "",
        body: updated!.body,
      })
    ).status,
    400,
  );
  db.close();
});

test("a full rewrite keeps user-typed text unless the user chooses to replace it", async () => {
  // Unit check of protection helpers.
  const aiOriginal = "Hey Ana,\nI saw your school streets work.\nUp for a quick chat?";
  const userEdited = "Hey Ana,\nMy own hand-written line about bike lanes.\nUp for a quick chat?";
  const kept = findProtectedLines(userEdited, aiOriginal);
  assert.deepEqual(kept, ["My own hand-written line about bike lanes."]);
  const enforced = preserveProtectedLines("Hey Ana,\nFree for 15 minutes?", userEdited, kept);
  assert.ok(enforced.includes("My own hand-written line about bike lanes."));

  // Full end-to-end test: user edits one line, clicks Shorter, mock Claude omits it -> server still preserves it!
  const { db, state, call, read, parseStream, lastSent } = await setup();
  await parseStream(await call("POST", "/prospects/1/drafts", { channel: "email" }));
  const [draft] = (await read()).drafts;

  const myLine = "I tested your open-street toolkit on my own block last month.";
  const editedBody = `Hey Ana,\n${myLine}\nUp for a quick 15-min chat?\nThanks,\nJo`;
  assert.equal((await call("PUT", `/drafts/${draft!.id}`, { subject: draft!.subject, body: editedBody })).status, 204);

  const [afterEdit] = (await read()).drafts;
  assert.deepEqual(afterEdit!.protectedLines, [myLine]);

  // Mock Claude returns a shorter draft that forgot to keep myLine.
  state.parts = ["Subject: Quick chat\n\nHey Ana,\nFree for 15 minutes next week?\nJo"];
  const shorter = await parseStream(
    await call("POST", "/prospects/1/drafts", {
      channel: "email",
      mode: "rewrite",
      instruction: "Make it shorter",
      label: "Shorter",
      current: { subject: afterEdit!.subject, body: afterEdit!.body },
      replaceUserText: false,
    }),
  );
  assert.equal(shorter.status, 200);
  assert.deepEqual(lastSent().keepLines, [myLine]);

  const [afterShorter] = (await read()).drafts;
  assert.ok(afterShorter!.body.includes(myLine), "User-typed line must survive a full rewrite");
  assert.deepEqual(afterShorter!.protectedLines, [myLine]);

  // Now the user explicitly opts in to replacing their edits.
  state.parts = ["Subject: Fresh start\n\nHey Ana,\nBrand new short message.\nJo"];
  await parseStream(
    await call("POST", "/prospects/1/drafts", {
      channel: "email",
      mode: "rewrite",
      instruction: "Make it shorter",
      label: "Shorter",
      current: { subject: afterShorter!.subject, body: afterShorter!.body },
      replaceUserText: true,
    }),
  );
  assert.equal(lastSent().keepLines, undefined);
  const [replaced] = (await read()).drafts;
  assert.ok(!replaced!.body.includes(myLine));
  assert.deepEqual(replaced!.protectedLines, []);
  db.close();
});

test("any earlier version can be restored and user edits coalesce cleanly", async () => {
  const { db, state, call, read, parseStream } = await setup();

  // v1: initial AI draft
  await parseStream(await call("POST", "/prospects/1/drafts", { channel: "email" }));
  const [v1Draft] = (await read()).drafts;

  // v2: consecutive user autosaves coalesce into one 'Your edits' version
  await call("PUT", `/drafts/${v1Draft!.id}`, { subject: "S1", body: "User draft one" });
  await call("PUT", `/drafts/${v1Draft!.id}`, { subject: "S1", body: "User draft two" });

  // v3: AI rewrite 'Shorter'
  state.parts = ["Subject: Short\n\nHey Ana, 15 min?"];
  await parseStream(
    await call("POST", "/prospects/1/drafts", {
      channel: "email",
      mode: "rewrite",
      instruction: "Make it shorter",
      label: "Shorter",
      replaceUserText: true,
    }),
  );

  // v4: AI rewrite 'More casual'
  state.parts = ["Subject: Quick coffee?\n\nHey Ana — grab 15 min soon?"];
  await parseStream(
    await call("POST", "/prospects/1/drafts", {
      channel: "email",
      mode: "rewrite",
      instruction: "Make it more casual",
      label: "More casual",
      replaceUserText: true,
    }),
  );

  const [latest] = (await read()).drafts;
  assert.equal(latest!.versions.length, 4);
  assert.deepEqual(
    latest!.versions.map((v) => [v.author, v.instruction]),
    [
      ["ai", ""],
      ["user", "Your edits"],
      ["ai", "Shorter"],
      ["ai", "More casual"],
    ],
  );
  assert.equal(latest!.versions[1]!.body, "User draft two");

  // Restore v1 (first draft)
  const r1 = await call("POST", `/drafts/${latest!.id}/versions/${latest!.versions[0]!.id}/restore`);
  assert.equal(r1.status, 200);
  const restored1 = (await r1.json()) as Draft;
  assert.equal(restored1.body, v1Draft!.body);
  assert.equal(restored1.currentVersionId, latest!.versions[0]!.id);
  assert.equal(restored1.versions.length, 4); // No versions lost.

  // Restore v2 (user's manual edits)
  const r2 = await call("POST", `/drafts/${latest!.id}/versions/${latest!.versions[1]!.id}/restore`);
  const restored2 = (await r2.json()) as Draft;
  assert.equal(restored2.body, "User draft two");
  assert.equal(restored2.edited, true);

  // Restore v3 ('Shorter')
  const r3 = await call("POST", `/drafts/${latest!.id}/versions/${latest!.versions[2]!.id}/restore`);
  const restored3 = (await r3.json()) as Draft;
  assert.equal(restored3.body, "Hey Ana, 15 min?");

  // Deleting the prospect cascades and removes all draft_versions.
  await call("DELETE", "/prospects/1");
  assert.equal(db.prepare("SELECT count(*) AS n FROM draft_versions").get()!.n, 0);
  db.close();
});

test("active time excludes idle time beyond 60 seconds and persists across restarts", async () => {
  // Deterministic clock test of createActiveTimer.
  let now = 1_000_000;
  const timer = createActiveTimer(0, { idleMs: IDLE_LIMIT_MS, now: () => now });
  assert.equal(IDLE_LIMIT_MS, 60_000);
  assert.equal(timer.seconds(), 0);
  assert.equal(timer.isActive(), false);

  // Active for 20s
  timer.activity();
  now += 20_000;
  timer.activity();
  assert.equal(timer.seconds(), 20);
  assert.equal(timer.isActive(), true);

  // Idle for 10 minutes (600s): timer pauses after 60s of inactivity, excluding 540s of idle time.
  now += 600_000;
  assert.equal(timer.isActive(), false);
  assert.equal(timer.seconds(), 80); // 20s + 60s before pause, NOT 620s!

  // Resume activity for 15s, then pause explicitly (e.g. window blur/hide).
  timer.activity();
  now += 15_000;
  timer.pause();
  assert.equal(timer.seconds(), 95);

  // Stay paused for 5 minutes -> adds 0s.
  now += 300_000;
  assert.equal(timer.seconds(), 95);
  assert.equal(formatActiveTime(95), "1m 35s");

  // Server persistence & monotonicity test.
  const { db, file, call, read, parseStream } = await setup();
  await parseStream(await call("POST", "/prospects/1/drafts", { channel: "email" }));
  const [draft] = (await read()).drafts;
  assert.equal(draft!.activeSeconds, 0);

  assert.equal((await call("POST", `/drafts/${draft!.id}/time`, { activeSeconds: 95 })).status, 204);
  assert.equal((await call("POST", `/drafts/${draft!.id}/time`, { activeSeconds: 40 })).status, 204); // Never goes backward.
  assert.equal((await call("POST", `/drafts/${draft!.id}/time`, { activeSeconds: -5 })).status, 400);
  assert.equal((await read()).drafts[0]!.activeSeconds, 95);
  db.close();

  const reopened = openDatabase(file);
  assert.equal(reopened.prepare("SELECT active_seconds FROM drafts WHERE id = ?").get(draft!.id)!.active_seconds, 95);
  reopened.close();
});

test("logs never contain rewrite instructions or message text", async () => {
  const { db, call, parseStream } = await setup();
  await parseStream(await call("POST", "/prospects/1/drafts", { channel: "email" }));
  await parseStream(
    await call("POST", "/prospects/1/drafts", {
      channel: "email",
      mode: "rewrite",
      instruction: "mention the SECRET_ROBOTICS_PROJECT instead",
    }),
  );
  assert.ok(logs.length > 0);
  assert.doesNotMatch(logs.join("\n"), /SECRET_ROBOTICS_PROJECT|school streets|Ana/i);
  db.close();
});
