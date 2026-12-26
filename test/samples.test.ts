import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/db.ts";
import type { Setup } from "../server/routes/samples.ts";
import { findContactDetails, removeContactDetails, splitSamples } from "../web/src/sampleText.ts";

const claude = new Anthropic({ apiKey: "unused" });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-"));
after(() => fs.rmSync(dir, { recursive: true }));

function open(name: string) {
  const db = openDatabase(path.join(dir, name, "test.db"));
  const app = createApp(db, claude);
  const call = (method: string, url: string, body?: unknown) =>
    app.request(`/api${url}`, {
      method,
      headers: { host: "127.0.0.1:4317", "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const setup = async () => (await (await call("GET", "/setup")).json()) as Setup;
  return { db, call, setup };
}

test("samples, About me and the privacy choice survive a restart", async () => {
  const first = open("restart");
  assert.deepEqual(await first.setup(), {
    samples: [], aboutMe: "", privacyAccepted: false, connected: true, voiceReady: false, noteLimit: 200, avoid: [],
  });
  await first.call("POST", "/privacy");
  await first.call("POST", "/samples", { channel: "email", texts: ["One", "Two"] });
  await first.call("PUT", "/about-me", { text: "Draft" });
  await first.call("PUT", "/about-me", { text: "Studies biology" });
  first.db.close();

  const second = open("restart");
  const setup = await second.setup();
  assert.deepEqual(setup.samples.map((sample) => sample.text), ["Two", "One"]);
  assert.equal(setup.aboutMe, "Studies biology");
  assert.equal(setup.privacyAccepted, true);
  second.db.close();
});

test("a sample can be edited", async () => {
  const { db, call, setup } = open("edit");
  await call("POST", "/samples", { channel: "email", texts: ["Before"] });
  const { id } = (await setup()).samples[0]!;
  assert.equal((await call("PUT", `/samples/${id}`, { channel: "linkedin_note", text: "After" })).status, 204);
  assert.deepEqual((await setup()).samples, [{ id, channel: "linkedin_note", text: "After" }]);
  assert.equal((await call("PUT", "/samples/999", { channel: "email", text: "x" })).status, 404);
  db.close();
});

test("deleting a sample leaves no trace in the database files", async () => {
  const { db, call, setup } = open("delete");
  await call("POST", "/samples", { channel: "email", texts: ["UNIQUE-SECRET-TEXT", "Keep me"] });
  const onDisk = () =>
    // The third file, -shm, holds no text, and Windows locks it while the database is open.
    ["test.db", "test.db-wal"].some((file) =>
      fs.readFileSync(path.join(dir, "delete", file)).includes("UNIQUE-SECRET-TEXT"),
    );
  assert.ok(onDisk());
  const target = (await setup()).samples.find((sample) => sample.text !== "Keep me")!;
  assert.equal((await call("DELETE", `/samples/${target.id}`)).status, 204);
  assert.deepEqual((await setup()).samples.map((sample) => sample.text), ["Keep me"]);
  assert.ok(!onDisk());
  db.close();
});

test("a bad paste saves nothing", async () => {
  const { db, call, setup } = open("invalid");
  for (const body of [
    null,
    { channel: "fax", texts: ["Hi"] },
    { channel: "email", texts: [] },
    { channel: "email", texts: ["Good", "   "] },
    { channel: "email", texts: ["Good", "x".repeat(20_001)] },
  ]) {
    assert.equal((await call("POST", "/samples", body)).status, 400);
  }
  assert.equal((await call("PUT", "/about-me", { text: "x".repeat(10_001) })).status, 400);
  assert.deepEqual((await setup()).samples, []);
  db.close();
});

test("a paste splits only on lines containing just ---", () => {
  assert.deepEqual(splitSamples("One\n---\nTwo -- still two\n----\nmore\r\n --- \r\nThree\n---\n"), [
    "One",
    "Two -- still two\n----\nmore",
    "Three",
  ]);
  assert.deepEqual(splitSamples(" \n---\n "), []);
});

test("contact details are found and removed", () => {
  for (const detail of [
    "jane.doe+work@mail.example.co.uk",
    "(415) 555-0134",
    "415-555-0134",
    "415.555.0134",
    "4155550134",
    "1 415 555 0134",
    "+1 (415) 555-0134",
    "+44 20 7946 0958",
    "555-0134",
  ]) {
    const text = `Reach me at ${detail}. Thanks!`;
    assert.deepEqual(findContactDetails(text), [detail]);
    assert.match(removeContactDetails(text), /^Reach me at \[(email|phone)\]\. Thanks!$/);
  }
});

test("ordinary numbers are not mistaken for phone numbers", () => {
  const text = "Class of 2024-2025, on 2025-05-12 at 10:30, 15-20 minutes, raised $1,250,000, room 4155, @jane";
  assert.deepEqual(findContactDetails(text), []);
});
