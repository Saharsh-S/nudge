// Uses a pretend Claude server on this computer, so nothing here costs money.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { serve } from "@hono/node-server";
import type { AiEvent } from "../server/ai/events.ts";
import { streamEvents } from "../server/ai/respond.ts";
import { streamText } from "../server/ai/stream.ts";

const KEY = "sk-ant-secret-test-key";
const PROMPT = "a very private prompt";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-"));

let reply: http.RequestListener;
let sent: any;
let logs: string[];
const upstream = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    sent = JSON.parse(body);
    reply(req, res);
  });
});
let baseURL: string;
let client: Anthropic;

before(async () => {
  await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", done));
  baseURL = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  client = new Anthropic({ apiKey: KEY, baseURL, maxRetries: 0 });
});
after(() => {
  upstream.closeAllConnections();
  upstream.close();
  fs.rmSync(dir, { recursive: true });
});
beforeEach(() => {
  logs = [];
  for (const level of ["log", "error"] as const) {
    mock.method(console, level, (...parts: unknown[]) => logs.push(parts.join(" ")));
  }
});
afterEach(() => mock.restoreAll());

const sse = (res: http.ServerResponse, type: string, data: object) =>
  res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);

function begin(res: http.ServerResponse) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  sse(res, "message_start", {
    message: {
      id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 0 },
    },
  });
  sse(res, "content_block_start", { index: 0, content_block: { type: "text", text: "" } });
}
const say = (res: http.ServerResponse, text: string) =>
  sse(res, "content_block_delta", { index: 0, delta: { type: "text_delta", text } });
function finish(res: http.ServerResponse, stop_reason: string) {
  sse(res, "content_block_stop", { index: 0 });
  sse(res, "message_delta", { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 34 } });
  sse(res, "message_stop", {});
  res.end();
}

const ask = (claude = client) =>
  streamEvents((signal) => streamText(claude, { task: "draft", prompt: PROMPT, signal }));
const events = async (response: Response): Promise<AiEvent[]> =>
  (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
const errorCode = async (claude = client) => {
  const last = (await events(ask(claude))).at(-1)!;
  assert.equal(last.type, "error");
  return last.type === "error" && last.code;
};

test("text arrives in pieces, then finishes", async () => {
  let release!: () => void;
  reply = (_req, res) => {
    begin(res);
    say(res, "Hello");
    release = () => {
      say(res, " there");
      finish(res, "end_turn");
    };
  };
  const reader = ask().body!.pipeThrough(new TextDecoderStream()).getReader();
  // The first word is readable while the pretend server is still holding back the rest.
  assert.deepEqual(JSON.parse((await reader.read()).value!), { type: "text", text: "Hello" });
  release();
  let rest = "";
  for (let part = await reader.read(); !part.done; part = await reader.read()) rest += part.value;
  assert.deepEqual(rest.trim().split("\n").map((line) => JSON.parse(line)), [
    { type: "text", text: " there" },
    { type: "done" },
  ]);
  assert.equal(sent.model, "claude-opus-5-6");
  assert.equal(sent.output_config.effort, "low");
  assert.equal(sent.fallbacks, "default");
  assert.match(logs.join("\n"), /in=12 out=34 stop=end_turn/);
});

test("Stop in the browser cancels the request to Claude", { timeout: 5000 }, async () => {
  const cancelled = new Promise<void>((resolve) => {
    reply = (_req, res) => {
      res.on("close", resolve);
      begin(res);
      say(res, "Once upon");
    };
  });
  // A real network connection, so this covers the whole path from the browser.
  const server = serve({ hostname: "127.0.0.1", port: 0, fetch: () => ask() }) as http.Server;
  await new Promise((done) => server.once("listening", done));
  const browser = new AbortController();
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, {
    signal: browser.signal,
  });
  await response.body!.getReader().read();
  browser.abort();
  await cancelled;
  server.close();
});

test("API failures become plain messages", async () => {
  const cases = [
    [400, "invalid_request_error", "rejected"],
    [401, "authentication_error", "bad_credentials"],
    [402, "billing_error", "no_credit"],
    [403, "permission_error", "not_allowed"],
    [429, "rate_limit_error", "rate_limited"],
    [500, "api_error", "unknown"],
    [529, "overloaded_error", "busy"],
  ] as const;
  for (const [status, type, code] of cases) {
    reply = (_req, res) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type, message: "raw upstream detail" } }));
    };
    assert.equal(await errorCode(), code);
  }
});

test("the monthly spend limit is not reported as a rate limit", async () => {
  reply = (_req, res) => {
    res.writeHead(429, { "content-type": "application/json" });
    const details = { error_code: "enforced_spend_limit_reached" };
    res.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "x", details } }));
  };
  assert.equal(await errorCode(), "spend_limit");
});

test("no connection is explained", async () => {
  // Port 1 refuses connections.
  const offline = new Anthropic({ apiKey: KEY, baseURL: "http://127.0.0.1:1", maxRetries: 0 });
  assert.equal(await errorCode(offline), "offline");
});

test("missing credentials are explained", async () => {
  const saved = { ...process.env };
  for (const name of Object.keys(process.env)) if (name.startsWith("ANTHROPIC_")) delete process.env[name];
  process.env.ANTHROPIC_CONFIG_DIR = path.join(dir, "no-sign-in");
  try {
    assert.equal(await errorCode(new Anthropic({ baseURL, maxRetries: 0 })), "no_credentials");
  } finally {
    Object.assign(process.env, saved);
    if (!saved.ANTHROPIC_CONFIG_DIR) delete process.env.ANTHROPIC_CONFIG_DIR;
  }
});

test("unfinished replies never count as done", async () => {
  for (const [stop, code] of [["refusal", "refused"], ["max_tokens", "cut_off"]] as const) {
    reply = (_req, res) => {
      begin(res);
      say(res, "Part");
      finish(res, stop);
    };
    assert.equal(await errorCode(), code);
  }
  reply = (_req, res) => {
    begin(res);
    say(res, "Part");
    sse(res, "error", { error: { type: "overloaded_error", message: "x" } });
    res.end();
  };
  assert.equal(await errorCode(), "busy");
  reply = (_req, res) => {
    begin(res);
    res.write("\n", () => res.destroy());
  };
  await errorCode();
});

test("logs and replies never contain the key or the message", async () => {
  reply = (_req, res) => {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: `${KEY} ${PROMPT}` } }));
  };
  const output = (await ask().text()) + logs.join("\n");
  assert.ok(logs.length > 0);
  assert.ok(!output.includes(KEY) && !output.includes(PROMPT));
});
