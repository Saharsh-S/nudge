// Tests for Spec 10b: Central agent selector (Claude, ChatGPT/OpenAI, Gemini). Uses mock SDKs, no paid calls.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import type { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import { createAiClients } from "../server/ai/client.ts";
import type { AiError } from "../server/ai/events.ts";
import type { AgentStatus } from "../server/ai/models.ts";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/db.ts";
import type { DraftEvent } from "../server/draftTypes.ts";
import type { Prospect } from "../server/prospectTypes.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-agent-"));
after(() => fs.rmSync(dir, { recursive: true }));

let logs: string[];
beforeEach(() => {
  logs = [];
  for (const level of ["log", "error"] as const) {
    mock.method(console, level, (...parts: unknown[]) => logs.push(parts.join(" ")));
  }
});
afterEach(() => mock.restoreAll());

let count = 0;
async function setup({ withOpenAI = true, withGemini = true } = {}) {
  const file = path.join(dir, String(++count), "test.db");
  const db = openDatabase(file);

  const claudeSent: any[] = [];
  const claude = new Anthropic({
    apiKey: "sk-ant-test",
    maxRetries: 0,
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init!.body));
      claudeSent.push(body);
      const line = (type: string, data: object) =>
        new TextEncoder().encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const stream = new ReadableStream({
        start(c) {
          c.enqueue(
            line("message_start", {
              message: {
                id: "msg_c",
                type: "message",
                role: "assistant",
                model: body.model,
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 2, output_tokens: 0 },
              },
            }),
          );
          c.enqueue(line("content_block_start", { index: 0, content_block: { type: "text", text: "" } }));
          c.enqueue(line("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Subject: Hi\n\nHey Ana, chat?" } }));
          c.enqueue(line("content_block_stop", { index: 0 }));
          c.enqueue(line("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 4 } }));
          c.enqueue(line("message_stop", {}));
          c.close();
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    },
  });

  const openaiSent: any[] = [];
  const openaiState = { status: 200 };
  const openai = withOpenAI
    ? new OpenAI({
        apiKey: "sk-openai-test",
        maxRetries: 0,
        fetch: async (_url, init) => {
          const body = JSON.parse(String(init!.body));
          openaiSent.push(body);
          if (openaiState.status !== 200) {
            return Response.json(
              { error: { message: "bad key", type: "invalid_request_error", code: "invalid_api_key" } },
              { status: openaiState.status },
            );
          }
          if (body.stream) {
            const chunks = [
              `data: ${JSON.stringify({ id: "cmpl_1", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: { content: "Subject: OpenAI hi\n\nHey Ana, " }, finish_reason: null }] })}\n\n`,
              `data: ${JSON.stringify({ id: "cmpl_1", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: { content: "up for 15 min?" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`,
              "data: [DONE]\n\n",
            ];
            const stream = new ReadableStream({
              start(c) {
                for (const part of chunks) c.enqueue(new TextEncoder().encode(part));
                c.close();
              },
            });
            return new Response(stream, { headers: { "content-type": "text/event-stream" } });
          }
          return Response.json({
            id: "cmpl_2",
            object: "chat.completion",
            model: body.model,
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: JSON.stringify({
                    claims: [
                      {
                        excerpt: "school streets",
                        about: "person",
                        supported: true,
                        quote: "Led twelve school streets",
                        aboutMeQuote: "",
                        note: "Matches profile",
                      },
                    ],
                  }),
                },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 12, completion_tokens: 8 },
          });
        },
      })
    : null;

  const geminiSent: any[] = [];
  const geminiState = { finishReason: "STOP" };
  const gemini = withGemini
    ? ({
        models: {
          async generateContentStream(req: any) {
            geminiSent.push({ kind: "stream", ...req });
            return (async function* () {
              yield { text: "Subject: Gemini hi\n\nHey Ana, ", candidates: [{}] };
              yield {
                text: "free for 15 min?",
                candidates: [{ finishReason: geminiState.finishReason }],
                usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 6 },
              };
            })();
          },
          async generateContent(req: any) {
            geminiSent.push({ kind: "structured", ...req });
            return {
              text: JSON.stringify({
                claims: [
                  {
                    excerpt: "school streets",
                    about: "person",
                    supported: true,
                    quote: "Led twelve school streets",
                    aboutMeQuote: "",
                    note: "Matches profile",
                  },
                ],
              }),
              candidates: [{ finishReason: geminiState.finishReason }],
              usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 7 },
            };
          },
        },
      } as unknown as GoogleGenAI)
    : null;

  const ai = createAiClients({ claude, openai, gemini });
  const app = createApp(db, ai, { connected: () => ai.hasKey(ai.selection.provider) });
  const call = async (method: string, url: string, body?: unknown) =>
    app.request(`/api${url}`, {
      method,
      headers: { host: "127.0.0.1:4317" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });

  await call("POST", "/privacy");
  await call("PUT", "/about-me", { text: "Studies biology" });
  await call("POST", "/samples", { channel: "email", texts: ["Hey Sam, free for 15 min?"] });
  db.prepare("INSERT INTO profiles (status, traits) VALUES ('active', ?)").run(
    JSON.stringify([{ id: "a", section: "openings", channel: null, text: "Opens with Hey", evidence: [], outOf: 1, status: "confirmed" }]),
  );
  db.prepare("INSERT INTO prospects (name, role, company, source_text) VALUES ('Ana', 'Planner', 'Porto', 'Led twelve school streets')").run();
  db.prepare("INSERT INTO angles (prospect_id, origin, point, why, quote, chosen) VALUES (1, 'ai', 'Ask about school streets', 'Specific', 'Led twelve school streets', 1)").run();

  return { db, file, ai, call, claudeSent, openaiSent, openaiState, geminiSent, geminiState };
}

test("agent provider and model selection persists across restarts and validates catalog", async () => {
  const { db, file, call } = await setup({ withOpenAI: true, withGemini: false });

  const initial = (await (await call("GET", "/agent")).json()) as AgentStatus;
  assert.deepEqual(initial, {
    provider: "claude",
    model: "claude-opus-5-6",
    connected: { claude: true, openai: true, gemini: false },
  });

  // Invalid provider or mismatched model is rejected.
  assert.equal((await call("PUT", "/agent", { provider: "unknown", model: "gpt-5" })).status, 400);
  assert.equal((await call("PUT", "/agent", { provider: "openai", model: "claude-opus-5-6" })).status, 400);

  // Switch to OpenAI GPT-4.1
  const switched = (await (await call("PUT", "/agent", { provider: "openai", model: "gpt-4.1" })).json()) as AgentStatus;
  assert.equal(switched.provider, "openai");
  assert.equal(switched.model, "gpt-4.1");
  db.close();

  // Reopen DB: selection survives restart.
  const reopened = openDatabase(file);
  const ai2 = createAiClients({ claude: new Anthropic({ apiKey: "sk-ant-test" }), openai: null, gemini: null });
  const app2 = createApp(reopened, ai2);
  const res = await app2.request("/api/agent", { headers: { host: "127.0.0.1:4317" } });
  const loaded = (await res.json()) as AgentStatus;
  assert.equal(loaded.provider, "openai");
  assert.equal(loaded.model, "gpt-4.1");
  reopened.close();
});

test("switching to Claude Sonnet, ChatGPT (OpenAI), and Gemini routes both streaming and structured checks", async () => {
  const { db, call, claudeSent, openaiSent, geminiSent } = await setup();

  // 1. Claude Sonnet 4.6 streaming
  assert.equal((await call("PUT", "/agent", { provider: "claude", model: "claude-sonnet-4-6" })).status, 200);
  const claudeDraft = await (await call("POST", "/prospects/1/drafts", { channel: "email" })).text();
  assert.deepEqual(JSON.parse(claudeDraft.trim().split("\n").at(-1)!) as DraftEvent, { type: "done" });
  assert.equal(claudeSent.at(-1).model, "claude-sonnet-4-6");

  // Older models only get the settings they accept.
  const settings = async (model: string) => {
    await call("PUT", "/agent", { provider: "claude", model });
    await (await call("POST", "/prospects/1/drafts", { channel: "email" })).text();
    await call("POST", "/prospects/find", { text: "Ana" });
    return claudeSent.slice(-2).map((body) => [body.model, body.output_config?.effort, body.fallbacks]);
  };
  assert.deepEqual(await settings("claude-haiku-4-5"), [["claude-haiku-4-5", undefined, undefined], ["claude-haiku-4-5", undefined, undefined]]);
  assert.deepEqual(await settings("claude-sonnet-4-6"), [["claude-sonnet-4-6", "low", undefined], ["claude-sonnet-4-6", "medium", undefined]]);
  assert.deepEqual(await settings("claude-opus-5-6"), [["claude-opus-5-6", "low", "default"], ["claude-opus-5-6", "medium", "default"]]);

  // 2. ChatGPT (OpenAI GPT-5) streaming + structured fact check
  assert.equal((await call("PUT", "/agent", { provider: "openai", model: "gpt-5" })).status, 200);
  const openaiStream = await (await call("POST", "/prospects/1/drafts", { channel: "email" })).text();
  assert.deepEqual(JSON.parse(openaiStream.trim().split("\n").at(-1)!) as DraftEvent, { type: "done" });
  assert.equal(openaiSent.at(-1).model, "gpt-5");

  const prospectAfterOpenai = (await (await call("GET", "/prospects/1")).json()) as Prospect;
  assert.equal(prospectAfterOpenai.drafts[0]!.subject, "OpenAI hi");
  assert.equal(prospectAfterOpenai.drafts[0]!.body, "Hey Ana, up for 15 min?");

  const openaiCheck = (await (
    await call("POST", `/drafts/${prospectAfterOpenai.drafts[0]!.id}/check`, {
      subject: "OpenAI hi",
      body: "Hey Ana, loved your school streets work!",
    })
  ).json()) as { type: "done"; claims: { supported: boolean }[] };
  assert.equal(openaiCheck.type, "done");
  assert.equal(openaiCheck.claims[0]!.supported, true);
  assert.equal(openaiSent.at(-1).response_format.type, "json_schema");

  // 3. Gemini Helium streaming + structured fact check
  assert.equal((await call("PUT", "/agent", { provider: "gemini", model: "gemini-helium" })).status, 200);
  const geminiStream = await (await call("POST", "/prospects/1/drafts", { channel: "email" })).text();
  assert.deepEqual(JSON.parse(geminiStream.trim().split("\n").at(-1)!) as DraftEvent, { type: "done" });
  assert.equal(geminiSent.at(-1).model, "gemini-helium");

  const prospectAfterGemini = (await (await call("GET", "/prospects/1")).json()) as Prospect;
  assert.equal(prospectAfterGemini.drafts[0]!.subject, "Gemini hi");
  assert.equal(prospectAfterGemini.drafts[0]!.body, "Hey Ana, free for 15 min?");

  const geminiCheck = (await (
    await call("POST", `/drafts/${prospectAfterGemini.drafts[0]!.id}/check`, {
      subject: "Gemini hi",
      body: "Hey Ana, loved your school streets work!",
    })
  ).json()) as { type: "done"; claims: { supported: boolean }[] };
  assert.equal(geminiCheck.type, "done");
  assert.equal(geminiCheck.claims[0]!.supported, true);
  assert.equal(geminiSent.at(-1).config.responseMimeType, "application/json");

  // Privacy: logs never contain keys or message text across any provider.
  assert.doesNotMatch(logs.join("\n"), /sk-ant-test|sk-openai-test|school streets|OpenAI hi|Gemini hi/i);
  db.close();
});

test("missing credentials, OpenAI auth failure, and Gemini safety refusal return clear plain errors", async () => {
  const { db, call } = await setup({ withOpenAI: false, withGemini: false });

  await call("PUT", "/agent", { provider: "openai", model: "gpt-4.1-mini" });
  const missingOpenAI = await (await call("POST", "/prospects/1/drafts", { channel: "email" })).text();
  const errOpenAI = JSON.parse(missingOpenAI.trim()) as AiError;
  assert.equal(errOpenAI.code, "no_credentials");
  assert.match(errOpenAI.message, /ChatGPT/);

  await call("PUT", "/agent", { provider: "gemini", model: "gemini-helium" });
  const missingGemini = await (await call("POST", "/prospects/1/drafts", { channel: "email" })).text();
  const errGemini = JSON.parse(missingGemini.trim()) as AiError;
  assert.equal(errGemini.code, "no_credentials");
  assert.match(errGemini.message, /Gemini/);
  db.close();

  // OpenAI 401 -> bad_credentials; Gemini SAFETY -> refused
  const s2 = await setup({ withOpenAI: true, withGemini: true });
  s2.openaiState.status = 401;
  await s2.call("PUT", "/agent", { provider: "openai", model: "gpt-5" });
  const badKeyText = await (await s2.call("POST", "/prospects/1/drafts", { channel: "email" })).text();
  assert.equal((JSON.parse(badKeyText.trim()) as AiError).code, "bad_credentials");

  s2.geminiState.finishReason = "SAFETY";
  await s2.call("PUT", "/agent", { provider: "gemini", model: "gemini-3.5-flash-lite" });
  const refusedText = await (await s2.call("POST", "/prospects/1/drafts", { channel: "email" })).text();
  assert.equal((JSON.parse(refusedText.trim().split("\n").at(-1)!) as AiError).code, "refused");

  // Gemini 404 -> not_allowed with safe status logging (never generic unknown).
  s2.ai.gemini = {
    models: {
      async generateContentStream() {
        const err = Object.assign(new Error("models/gemini-2.5-flash is not found"), { status: 404 });
        throw err;
      },
    },
  } as unknown as GoogleGenAI;
  const notFoundText = await (await s2.call("POST", "/prospects/1/drafts", { channel: "email" })).text();
  const notFoundErr = JSON.parse(notFoundText.trim()) as AiError;
  assert.equal(notFoundErr.code, "not_allowed");
  assert.match(notFoundErr.message, /Agent tab/i);
  assert.match(logs.join("\n"), /\[gemini\] draft failed: not_allowed status=404/);
  s2.db.close();
});
