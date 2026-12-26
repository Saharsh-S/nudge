import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { importOldData } from "../desktop/oldData.ts";
import { openDatabase } from "../server/db.ts";
import { type Activity, nextStep } from "../server/nextStep.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-"));
after(() => fs.rmSync(dir, { recursive: true }));

test("the blob suggests each step in order", () => {
  const db = openDatabase(path.join(dir, "steps", "test.db"));
  let connected = false;
  const activity: Activity = { learning: false, finding: false, drafting: null, connected: () => connected, onChange() {} };
  const step = () => nextStep(db, activity);
  const profile = (status: string) => db.prepare("INSERT INTO profiles (status, traits) VALUES (?, '[]')").run(status);

  assert.deepEqual(step(), { step: "welcome" });
  db.exec("INSERT INTO app_info VALUES ('privacy_accepted_at', 'now')");
  assert.deepEqual(step(), { step: "samples", missing: 5 });
  for (let i = 0; i < 5; i++) db.exec("INSERT INTO samples (channel, text) VALUES ('email', 'Hi')");
  assert.deepEqual(step(), { step: "connect" });
  connected = true;
  assert.deepEqual(step(), { step: "learn" });
  activity.learning = true;
  assert.deepEqual(step(), { step: "learning" });
  activity.learning = false;
  profile("draft");
  assert.deepEqual(step(), { step: "review" });
  db.exec("UPDATE profiles SET status = 'active'");
  assert.deepEqual(step(), { step: "about" });
  db.exec("INSERT INTO about_me VALUES (1, 'Studies biology', 'now')");
  assert.deepEqual(step(), { step: "ready" });
  activity.finding = true;
  assert.deepEqual(step(), { step: "finding" });
  activity.finding = false;
  db.exec("INSERT INTO prospects (id, name, role, company, source_text) VALUES (1, 'Ana', '', '', 'text')");
  assert.deepEqual(step(), { step: "ready" }); // Nothing to choose from.
  db.exec("INSERT INTO angles (prospect_id, origin, point) VALUES (1, 'user', 'Bike lanes')");
  assert.deepEqual(step(), { step: "choose", name: "Ana" });
  db.exec("UPDATE angles SET chosen = 1");
  assert.deepEqual(step(), { step: "write", name: "Ana" });
  activity.drafting = { name: "Ana" };
  assert.deepEqual(step(), { step: "drafting", name: "Ana" });
  activity.drafting = null;
  db.exec("INSERT INTO drafts (prospect_id, channel, body) VALUES (1, 'email', 'Hey')");
  assert.deepEqual(step(), { step: "ready" });
  // A finished profile still counts if samples are deleted later.
  db.exec("DELETE FROM samples");
  assert.deepEqual(step(), { step: "ready" });
  db.close();
});

test("earlier data is copied once, and the original is left alone", async () => {
  const from = path.join(dir, "old");
  const to = path.join(dir, "new");
  assert.equal(await importOldData(from, to), false); // Nothing to copy.
  const old = openDatabase(path.join(from, "coffeechat.db"));
  old.exec("INSERT INTO samples (channel, text) VALUES ('email', 'Precious')");
  // Copied while still open, so changes not yet written to the main file must come along too.
  assert.equal(await importOldData(from, to), true);
  const read = (folder: string) => {
    const db = new DatabaseSync(path.join(folder, "coffeechat.db"));
    const texts = db.prepare("SELECT text FROM samples").all().map((row) => row.text);
    db.close();
    return texts;
  };
  assert.deepEqual(read(to), ["Precious"]);
  assert.deepEqual(read(from), ["Precious"]);
  old.exec("DELETE FROM samples");
  assert.equal(await importOldData(from, to), false); // Never overwrites newer data.
  assert.deepEqual(read(to), ["Precious"]);
  assert.deepEqual(fs.readdirSync(to), ["coffeechat.db"]);
  old.close();
});

test("a damaged old file is reported and not half-copied", async () => {
  const from = path.join(dir, "damaged");
  const to = path.join(dir, "after-damaged");
  fs.mkdirSync(from);
  fs.writeFileSync(path.join(from, "coffeechat.db"), "this is not a database".repeat(100));
  await assert.rejects(importOldData(from, to));
  assert.ok(!fs.existsSync(path.join(to, "coffeechat.db")));
});
