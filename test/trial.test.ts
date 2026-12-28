// Tests for Spec 11: 20-message trial. Uses a pretend Claude, so nothing costs money.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/db.ts";
import type { Prospect } from "../server/prospectTypes.ts";
import {
  estimateCostUsd,
  formatUsd,
  medianMinutes,
  type SentRecord,
  type TrialSummary,
} from "../server/trialTypes.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-s11-"));
after(() => fs.rmSync(dir, { recursive: true }));

beforeEach(() => {
  for (const level of ["log", "error"] as const) {
    mock.method(console, level, () => {});
  }
});
afterEach(() => mock.restoreAll());

test("medianMinutes and cost helpers calculate accurately across edge cases", () => {
  assert.equal(medianMinutes([]), null);
  assert.equal(medianMinutes([120]), 2);
  assert.equal(medianMinutes([60, 120, 300]), 2);
  assert.equal(medianMinutes([60, 120, 180, 300]), 2.5);

  // 1M input + 1M output on claude-sonnet-4-6 = $3 + $15 = $18
  assert.equal(estimateCostUsd("claude-sonnet-4-6", 1_000_000, 1_000_000), 18);
  assert.equal(estimateCostUsd("claude-opus-5-6", 1_000_000, 1_000_000, 1_000_000), 24.2);
  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(0.002), "<$0.01");
  assert.equal(formatUsd(1.234), "$1.23");
});

let count = 0;
async function setup() {
  const file = path.join(dir, String(++count), "test.db");
  const db = openDatabase(file);
  const claude = new Anthropic({
    apiKey: "sk-ant-test",
    maxRetries: 0,
    fetch: async () => {
      const line = (type: string, data: object) =>
        new TextEncoder().encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const body = new ReadableStream({
        start(stream) {
          stream.enqueue(
            line("message_start", {
              message: {
                id: "msg_t",
                type: "message",
                role: "assistant",
                model: "claude-opus-5-6",
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 1000, output_tokens: 0 },
              },
            }),
          );
          stream.enqueue(line("content_block_start", { index: 0, content_block: { type: "text", text: "" } }));
          stream.enqueue(line("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Subject: Hi\n\nHey there, up for a 15-min chat?" } }));
          stream.enqueue(line("content_block_stop", { index: 0 }));
          stream.enqueue(line("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 200 } }));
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

  await call("POST", "/privacy");
  await call("PUT", "/about-me", { text: "Biology student" });
  await call("POST", "/samples", { channel: "email", texts: ["Hey Sam, 15 min chat?"] });
  db.prepare("INSERT INTO profiles (status, traits) VALUES ('active', ?)").run(
    JSON.stringify([{ id: "a", section: "openings", channel: null, text: "Opens with Hey", evidence: [], outOf: 1, status: "confirmed" }]),
  );

  for (const name of ["Ana", "Ben", "Cara", "Dan"]) {
    const id = Number(
      db.prepare("INSERT INTO prospects (name, role, company, source_text) VALUES (?, 'Engineer', 'Lab', 'Built tool')").run(name).lastInsertRowid,
    );
    db.prepare("INSERT INTO angles (prospect_id, origin, point, why, quote, chosen) VALUES (?, 'ai', 'Ask about tool', 'Specific', 'Built tool', 1)").run(id);
  }

  return { db, file, call };
}

test("mark as sent, ratings, optional reasons, usual time and trial totals match saved messages", async () => {
  const { db, file, call } = await setup();

  // Draft 4 messages across 4 prospects (also records 4 AI usage entries: 4000 in, 800 out).
  const draftIds: number[] = [];
  for (const prospectId of [1, 2, 3, 4]) {
    const res = await call("POST", `/prospects/${prospectId}/drafts`, { channel: "email" });
    await res.text();
    const prospect = (await (await call("GET", `/prospects/${prospectId}`)).json()) as Prospect;
    draftIds.push(prospect.drafts[0]!.id);
  }

  // Record active times: 60s, 120s, 180s, 300s (median = 150s = 2.5 min).
  await call("POST", `/drafts/${draftIds[0]}/time`, { seconds: 50 });
  await call("POST", `/drafts/${draftIds[1]}/time`, { seconds: 120 });
  await call("POST", `/drafts/${draftIds[2]}/time`, { seconds: 180 });
  await call("POST", `/drafts/${draftIds[3]}/time`, { seconds: 300 });

  // Mark draft 1 as sent (adding 10 extraSeconds -> 60s total). Usual time hasn't been set yet -> null.
  const sent1Res = await call("POST", `/drafts/${draftIds[0]}/sent`, {
    subject: "Final subject 1",
    body: "Final body 1",
    extraSeconds: 10,
  });
  assert.equal(sent1Res.status, 200);
  const sent1 = (await sent1Res.json()) as SentRecord & { usualMinutes: number | null };
  assert.equal(sent1.activeSeconds, 60);
  assert.equal(sent1.usualMinutes, null);

  // Save usual writing time once (12 minutes).
  assert.equal((await call("PUT", "/trial/usual-minutes", { minutes: 0 })).status, 400);
  assert.equal((await call("PUT", "/trial/usual-minutes", { minutes: 12 })).status, 204);

  // Marking the same draft sent again updates final text without double-counting.
  const sent1Again = (await (
    await call("POST", `/drafts/${draftIds[0]}/sent`, {
      subject: "Final subject 1 updated",
      body: "Final body 1 updated",
    })
  ).json()) as SentRecord & { usualMinutes: number | null };
  assert.equal(sent1Again.eventId, sent1.eventId);
  assert.equal(sent1Again.usualMinutes, 12); // Already answered -> won't be asked again.

  // Mark the other 3 drafts as sent.
  const sent2 = (await (await call("POST", `/drafts/${draftIds[1]}/sent`, { subject: "S2", body: "B2" })).json()) as SentRecord;
  const sent3 = (await (await call("POST", `/drafts/${draftIds[2]}/sent`, { subject: "S3", body: "B3" })).json()) as SentRecord;
  const sent4 = (await (await call("POST", `/drafts/${draftIds[3]}/sent`, { subject: "S4", body: "B4" })).json()) as SentRecord;

  // Save ratings and optional reasons.
  assert.equal(
    (await call("PUT", `/trial/events/${sent1.eventId}/feedback`, { rating: "sounds_like_me", reasons: [] })).status,
    200,
  );
  assert.equal(
    (await call("PUT", `/trial/events/${sent2.eventId}/feedback`, { rating: "sounds_like_me", reasons: [] })).status,
    200,
  );
  assert.equal(
    (
      await call("PUT", `/trial/events/${sent3.eventId}/feedback`, {
        rating: "close",
        reasons: ["too_long", "too_formal"],
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call("PUT", `/trial/events/${sent4.eventId}/feedback`, {
        rating: "not_me",
        reasons: ["too_long", "wrong_wording"],
      })
    ).status,
    200,
  );

  // Invalid rating / missing event rejected cleanly.
  assert.equal(
    (await call("PUT", `/trial/events/${sent1.eventId}/feedback`, { rating: "amazing", reasons: [] })).status,
    400,
  );
  assert.equal(
    (await call("PUT", "/trial/events/9999/feedback", { rating: "close", reasons: [] })).status,
    404,
  );

  // Check trial page totals match the 4 saved messages exactly.
  const summary = (await (await call("GET", "/trial")).json()) as TrialSummary;
  assert.equal(summary.goal, 20);
  assert.equal(summary.sentCount, 4);
  assert.equal(summary.ratedCount, 4);
  assert.equal(summary.medianActiveMinutes, 2.5);
  assert.equal(summary.usualMinutes, 12);
  assert.deepEqual(summary.ratings, { sounds_like_me: 2, close: 1, not_me: 1 });
  assert.deepEqual(summary.commonReasons, [
    { reason: "too_long", count: 2 },
    { reason: "too_formal", count: 1 },
    { reason: "wrong_wording", count: 1 },
  ]);
  assert.equal(summary.totalInputTokens, 4000);
  assert.equal(summary.totalOutputTokens, 800);
  assert.ok(summary.estimatedCostUsd > 0);
  assert.equal(summary.messages.length, 4);

  // Draft read also exposes its saved `sent` record (rating + reasons).
  const prospect3 = (await (await call("GET", "/prospects/3")).json()) as Prospect;
  assert.equal(prospect3.drafts[0]!.sent?.rating, "close");
  assert.deepEqual(prospect3.drafts[0]!.sent?.reasons, ["too_long", "too_formal"]);
  db.close();

  // Survives restart cleanly, including final_subject / final_body on drafts.
  const reopened = openDatabase(file);
  const savedDraft = reopened
    .prepare("SELECT final_subject, final_body, active_seconds FROM drafts WHERE id = ?")
    .get(draftIds[0]!) as { final_subject: string; final_body: string; active_seconds: number };
  assert.equal(savedDraft.final_subject, "Final subject 1 updated");
  assert.equal(savedDraft.final_body, "Final body 1 updated");
  assert.equal(savedDraft.active_seconds, 60);

  // Deleting a prospect removes its sent event cleanly.
  reopened.prepare("DELETE FROM prospects WHERE id = 4").run();
  const remaining = reopened.prepare("SELECT count(*) AS n FROM events WHERE kind = 'sent'").get()!.n;
  assert.equal(remaining, 3);
  reopened.close();
});
