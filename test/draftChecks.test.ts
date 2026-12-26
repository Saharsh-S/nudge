// Tests for Spec 10: Draft checks. Uses a pretend Claude, so nothing costs money.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import type { AiError } from "../server/ai/events.ts";
import { createApp } from "../server/app.ts";
import type { Channel } from "../server/channels.ts";
import { openDatabase } from "../server/db.ts";
import {
  type AvoidRule,
  type CheckKind,
  type FactClaim,
  runInstantChecks,
  verifyFactCheck,
} from "../server/draftChecks.ts";
import type { DraftEvent, DraftText } from "../server/draftTypes.ts";
import type { Prospect } from "../server/prospectTypes.ts";
import type { Setup } from "../server/routes/samples.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-s10-"));
after(() => fs.rmSync(dir, { recursive: true }));

let logs: string[];
beforeEach(() => {
  logs = [];
  for (const level of ["log", "error"] as const) {
    mock.method(console, level, (...parts: unknown[]) => logs.push(parts.join(" ")));
  }
});
afterEach(() => mock.restoreAll());

const AVOID: AvoidRule[] = [
  { channel: null, text: 'Avoid "I hope this finds you well", open with "Hey" instead.' },
  { channel: null, text: 'Never use "pick your brain"' },
  { channel: "email", text: "Avoid exclamation marks" },
  { channel: "linkedin_note", text: "Avoid circling back" },
];

type Fixture = {
  name: string;
  channel: Channel;
  personName: string;
  noteLimit?: number;
  draft: DraftText;
  expectedKinds: CheckKind[];
};

const GOOD_DRAFTS: Fixture[] = [
  {
    name: "clean concise email",
    channel: "email",
    personName: "Ana Ruiz",
    draft: {
      subject: "Your school streets work",
      body: "Hey Ana,\n\nI saw you led the redesign of twelve school streets in Porto. I study urban biology and would love to hear how the first one came together.\n\nWould you be up for a 15-minute chat next week?\n\nThanks,\nJo",
    },
    expectedKinds: [],
  },
  {
    name: "clean email addressing by title and last name",
    channel: "email",
    personName: "Dr. Rohan Patel",
    draft: {
      subject: "Your spatial transcriptomics paper",
      body: "Hi Dr. Patel,\n\nYour recent work on myeloid niches stood out to me. Could we grab 15 minutes next week to talk about how your lab validated the model?\n\nBest,\nJo",
    },
    expectedKinds: [],
  },
  {
    name: "clean LinkedIn note within 200 characters",
    channel: "linkedin_note",
    personName: "Ana Ruiz",
    noteLimit: 200,
    draft: {
      subject: "",
      body: "Hey Ana, your work on the twelve school streets in Porto caught my eye. Would love to connect for a quick 15-min chat!",
    },
    expectedKinds: [], // Exclamation mark avoid rule is email-only.
  },
  {
    name: "clean LinkedIn message with pleasantry plus one real ask",
    channel: "linkedin_message",
    personName: "Ana Ruiz",
    draft: {
      subject: "",
      body: "Hey Ana, how are you?\n\nI saw your school streets redesign in Porto and I'm exploring urban ecology myself. Up for a quick 15-minute chat sometime next week?",
    },
    expectedKinds: [],
  },
];

const BAD_DRAFTS: Fixture[] = [
  {
    name: "LinkedIn connection note over 200-character limit",
    channel: "linkedin_note",
    personName: "Ana Ruiz",
    noteLimit: 200,
    draft: {
      subject: "",
      body: "Hey Ana, I saw that you led the redesign of twelve school streets across Porto and transformed how families walk to school every morning. I am studying urban biology right now and would love to hear how you built support for the pilot. Up for a quick 15-minute chat?",
    },
    expectedKinds: ["length"],
  },
  {
    name: "leftover placeholders in subject and body",
    channel: "email",
    personName: "Ana Ruiz",
    draft: {
      subject: "Quick question about [Company]",
      body: "Hey Ana,\n\nI loved your talk on {topic} and wanted to ask if you're free for a 15-minute chat?\n\nThanks,\n[Your Name]",
    },
    expectedKinds: ["placeholder", "placeholder", "placeholder"],
  },
  {
    name: "wrong recipient name in greeting",
    channel: "email",
    personName: "Ana Ruiz",
    draft: {
      subject: "School streets",
      body: "Hey Marcus,\n\nI saw you led twelve school streets in Porto. Would you be up for a quick 15-minute chat next week?\n\nThanks,\nJo",
    },
    expectedKinds: ["wrong_name"],
  },
  {
    name: "missing ask",
    channel: "email",
    personName: "Ana Ruiz",
    draft: {
      subject: "School streets",
      body: "Hey Ana,\n\nI saw you led the redesign of twelve school streets in Porto. I study urban biology and found your project really interesting.\n\nThanks,\nJo",
    },
    expectedKinds: ["missing_ask"],
  },
  {
    name: "more than one ask",
    channel: "email",
    personName: "Ana Ruiz",
    draft: {
      subject: "School streets",
      body: "Hey Ana,\n\nI saw your school streets work in Porto. Would you be up for a 15-minute chat next week? Also, could you review my portfolio and introduce me to your hiring manager?\n\nThanks,\nJo",
    },
    expectedKinds: ["too_many_asks"],
  },
  {
    name: "phrases and punctuation on avoid list",
    channel: "email",
    personName: "Ana Ruiz",
    draft: {
      subject: "Quick chat",
      body: "Hey Ana,\n\nI hope this finds you well! I'd love to pick your brain about school streets for 15 minutes next week?\n\nThanks,\nJo",
    },
    expectedKinds: ["avoid", "avoid", "avoid"],
  },
];

test("saved set of good drafts pass instant checks with zero issues", () => {
  for (const sample of GOOD_DRAFTS) {
    const issues = runInstantChecks({
      channel: sample.channel,
      draft: sample.draft,
      noteLimit: sample.noteLimit ?? 200,
      personName: sample.personName,
      avoid: AVOID,
    });
    assert.deepEqual(
      issues.map((i) => i.kind),
      sample.expectedKinds,
      `Expected no issues for good draft: ${sample.name}`,
    );
  }
});

test("saved set of bad drafts flag every expected mistake with highlight spans", () => {
  for (const sample of BAD_DRAFTS) {
    const issues = runInstantChecks({
      channel: sample.channel,
      draft: sample.draft,
      noteLimit: sample.noteLimit ?? 200,
      personName: sample.personName,
      avoid: AVOID,
    });
    assert.deepEqual(
      issues.map((i) => i.kind),
      sample.expectedKinds,
      `Mismatch on bad draft: ${sample.name}`,
    );
    // Every flagged issue should carry a concrete fix instruction.
    for (const issue of issues) {
      assert.ok(issue.fixInstruction, `Missing fixInstruction for ${sample.name} (${issue.kind})`);
    }
  }

  // Connection note over the limit specifically highlights the overflow tail as you type.
  const noteIssues = runInstantChecks({
    channel: "linkedin_note",
    draft: BAD_DRAFTS[0]!.draft,
    noteLimit: 200,
    personName: "Ana Ruiz",
    avoid: AVOID,
  });
  assert.equal(noteIssues[0]!.highlight?.start, 200);
  assert.equal(noteIssues[0]!.highlight?.end, BAD_DRAFTS[0]!.draft.body.length);

  // Wrong name highlights the exact wrong name in the greeting.
  const nameIssues = runInstantChecks({
    channel: "email",
    draft: BAD_DRAFTS[2]!.draft,
    noteLimit: 200,
    personName: "Ana Ruiz",
    avoid: AVOID,
  });
  assert.equal(nameIssues[0]!.highlight?.text, "Marcus");
});

test("a made-up shared school is flagged as unsupported even if Claude claims it is supported", () => {
  const draft: DraftText = {
    subject: "Fellow McMaster alum",
    body: "Hey Ana,\n\nAs a fellow McMaster grad, I loved your school streets work in Porto. Free for 15 minutes next week?",
  };
  const verified = verifyFactCheck(
    [
      {
        excerpt: "As a fellow McMaster grad",
        about: "both",
        // Pretend Claude mistakenly marked this supported using only the user's About me!
        supported: true,
        quote: "McMaster",
        aboutMeQuote: "McMaster",
        note: "Both went to McMaster",
      },
      {
        excerpt: "your school streets work in Porto",
        about: "person",
        supported: true,
        quote: "Led twelve school streets",
        aboutMeQuote: "",
        note: "Matches profile",
      },
    ],
    draft,
    {
      personText: "Ana Ruiz\nTransport Planner\nCity of Porto\nLed twelve school streets",
      aboutMe: "Biology student at McMaster University",
      userReasons: "",
    },
  );

  // Shared school is downgraded to unsupported because Ana's profile never mentions McMaster!
  assert.equal(verified.claims[0]!.supported, false);
  assert.equal(verified.claims[0]!.quote, "");
  assert.equal(verified.claims[0]!.highlight?.text, "As a fellow McMaster grad");
  assert.ok(verified.claims[0]!.fixInstruction);

  // Truly supported person claim stays supported with its verified quote.
  assert.equal(verified.claims[1]!.supported, true);
  assert.equal(verified.claims[1]!.quote, "Led twelve school streets");
});

const TRAITS = [
  { id: "a", section: "openings", channel: null, text: "Opens with Hey", evidence: [], outOf: 3, status: "confirmed" },
  { id: "b", section: "avoid", channel: null, text: 'Avoid "pick your brain"', evidence: [], outOf: 3, status: "confirmed" },
  { id: "c", section: "avoid", channel: null, text: 'Avoid "REJECTED PHRASE"', evidence: [], outOf: 3, status: "rejected" },
];

let count = 0;
async function setup() {
  const file = path.join(dir, String(++count), "test.db");
  const db = openDatabase(file);
  const state = {
    sent: [] as any[],
    checkResponse: {
      claims: [
        {
          excerpt: "you led twelve school streets",
          about: "person",
          supported: true,
          quote: "Led twelve school streets",
          aboutMeQuote: "",
          note: "From saved profile",
        },
      ],
    } as unknown,
    checkStop: "end_turn",
    checkStatus: 200,
    streamParts: ["Hey Ana,"],
  };

  const claude = new Anthropic({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (_url, init) => {
      const payload = JSON.parse(String(init!.body));
      state.sent.push(payload);
      if (payload.stream) {
        const line = (type: string, data: object) =>
          new TextEncoder().encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
        const body = new ReadableStream({
          start(stream) {
            stream.enqueue(
              line("message_start", {
                message: {
                  id: "msg_w",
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
            for (const text of state.streamParts) {
              stream.enqueue(line("content_block_delta", { index: 0, delta: { type: "text_delta", text } }));
            }
            stream.enqueue(line("content_block_stop", { index: 0 }));
            stream.enqueue(
              line("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 3 } }),
            );
            stream.enqueue(line("message_stop", {}));
            stream.close();
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      }

      if (state.checkStatus !== 200) {
        return Response.json(
          { type: "error", error: { type: "api_error", message: "server error" } },
          { status: state.checkStatus },
        );
      }
      return Response.json({
        id: "msg_chk",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-6",
        stop_sequence: null,
        content: [{ type: "text", text: typeof state.checkResponse === "string" ? state.checkResponse : JSON.stringify(state.checkResponse) }],
        stop_reason: state.checkStop,
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    },
  });

  const app = createApp(db, claude);
  const call = async (method: string, url: string, body?: unknown) =>
    app.request(`/api${url}`, {
      method,
      headers: { host: "127.0.0.1:4317" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });

  await call("POST", "/privacy");
  await call("PUT", "/about-me", { text: "Biology student at McMaster University" });
  await call("POST", "/samples", { channel: "email", texts: ["Hey Sam, quick 15-min chat?"] });
  db.prepare("INSERT INTO profiles (status, traits) VALUES ('active', ?)").run(JSON.stringify(TRAITS));
  db.prepare("INSERT INTO prospects (name, role, company, source_text) VALUES ('Ana Ruiz', 'Planner', 'City of Porto', 'Ana Ruiz — Planner at City of Porto. Led twelve school streets.')").run();
  db.prepare("INSERT INTO angles (prospect_id, origin, point, why, quote, chosen) VALUES (1, 'ai', 'Ask about school streets', 'Specific project', 'Led twelve school streets', 1)").run();
  // Create an initial draft via streaming write.
  state.streamParts = [
    "Subject: School streets\n\nHey Marcus,\n\nAs a fellow McMaster grad, I saw you led twelve school streets. Free for a 15-minute chat?\n\nThanks,\nJo",
  ];
  await (await call("POST", "/prospects/1/drafts", { channel: "email" })).text();
  const read = async () => (await (await call("GET", "/prospects/1")).json()) as Prospect;
  return { db, state, call, read };
}

test("GET /api/setup exposes only active avoid traits", async () => {
  const { db, call } = await setup();
  const setupData = (await (await call("GET", "/setup")).json()) as Setup;
  assert.deepEqual(setupData.avoid, [{ channel: null, text: 'Avoid "pick your brain"' }]);
  db.close();
});

test("POST /api/drafts/:id/check verifies claims, flags made-up shared school, and never passes on failure", async () => {
  const { db, state, call, read } = await setup();
  const [draft] = (await read()).drafts;

  // 1. Supported + unsupported shared school check.
  state.checkResponse = {
    claims: [
      {
        excerpt: "As a fellow McMaster grad",
        about: "both",
        supported: false,
        quote: "",
        aboutMeQuote: "",
        note: "Ana's profile does not mention McMaster.",
      },
      {
        excerpt: "you led twelve school streets",
        about: "person",
        supported: true,
        quote: "Led twelve school streets",
        aboutMeQuote: "",
        note: "Matches profile",
      },
    ],
  };
  const okRes = await call("POST", `/drafts/${draft!.id}/check`, { subject: draft!.subject, body: draft!.body });
  assert.equal(okRes.status, 200);
  const okData = (await okRes.json()) as { type: "done"; claims: FactClaim[] };
  assert.equal(okData.type, "done");
  assert.equal(okData.claims[0]!.supported, false);
  assert.equal(okData.claims[0]!.highlight?.text, "As a fellow McMaster grad");
  assert.equal(okData.claims[1]!.supported, true);
  assert.equal(okData.claims[1]!.quote, "Led twelve school streets");
  assert.equal(state.sent.at(-1).output_config.effort, "medium");

  // 2. If the fact check fails (API error, refusal, cut-off, bad JSON), it returns an AiError ("Not checked"), never passing!
  for (const failure of [
    { status: 500, stop: "end_turn", response: {} },
    { status: 200, stop: "refusal", response: {} },
    { status: 200, stop: "max_tokens", response: {} },
    { status: 200, stop: "end_turn", response: "not json" },
  ]) {
    state.checkStatus = failure.status;
    state.checkStop = failure.stop;
    state.checkResponse = failure.response;
    const res = await call("POST", `/drafts/${draft!.id}/check`, { subject: draft!.subject, body: draft!.body });
    const data = (await res.json()) as AiError;
    assert.equal(data.type, "error", `Failure case should return AiError, not pass: ${JSON.stringify(failure)}`);
  }

  // Privacy: logs never contain draft text or claims.
  assert.doesNotMatch(logs.join("\n"), /McMaster|Marcus|school streets/i);
  db.close();
});

test("Fix this uses Spec 09 selected-text rewrite and leaves the rest of the draft untouched", async () => {
  const { db, state, call, read } = await setup();
  const [draft] = (await read()).drafts;

  // Instant check catches the wrong name ("Marcus") with its exact span.
  const issues = runInstantChecks({
    channel: "email",
    draft: draft!,
    noteLimit: 200,
    personName: "Ana Ruiz",
    avoid: [],
  });
  const wrongName = issues.find((i) => i.kind === "wrong_name");
  assert.ok(wrongName?.highlight);
  const { start, end, text } = wrongName.highlight;
  const before = draft!.body.slice(0, start);
  const after = draft!.body.slice(end);

  // Trigger Fix this via Spec 09's exact selection-rewrite endpoint.
  state.streamParts = ["Ana"];
  const fixRes = await call("POST", "/prospects/1/drafts", {
    channel: "email",
    instruction: wrongName.fixInstruction,
    keep: true,
    selection: { start, end, text },
  });
  assert.equal(fixRes.status, 200);
  const events = (await fixRes.text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as DraftEvent);
  assert.deepEqual(events.at(-1), { type: "done" });

  // Verify ONLY "Marcus" changed to "Ana" and every other character stayed identical.
  const [fixed] = (await read()).drafts;
  assert.equal(fixed!.subject, draft!.subject);
  assert.equal(fixed!.body, `${before}Ana${after}`);
  db.close();
});
