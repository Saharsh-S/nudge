import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "../server/app.ts";
import { HOST } from "../server/config.ts";
import { migrate, openDatabase, schemaVersion } from "../server/db.ts";

const claude = new Anthropic({ apiKey: "unused" });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-"));
after(() => {
  db.close(); // Windows can't delete a file that is still open.
  fs.rmSync(dir, { recursive: true });
});

const GOOD_HOST = "127.0.0.1:4317";
const db = openDatabase(path.join(dir, "app", "test.db"));
const app = createApp(db, claude);
const status = (headers: Record<string, string>, target = app) =>
  target.request("/api/status", { headers });

test("the app's own requests work", async () => {
  for (const host of [GOOD_HOST, "localhost:4317"]) {
    const response = await status({ host, origin: `http://${host}` });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { server: true, database: true });
  }
  assert.equal((await status({ host: GOOD_HOST })).status, 200);
});

test("foreign Host and Origin headers are rejected", async () => {
  assert.equal((await status({ host: "evil.example" })).status, 403);
  assert.equal((await status({ host: "evil.example:4317" })).status, 403);
  assert.equal((await status({})).status, 403);
  for (const origin of ["https://evil.example", "null", "http://127.0.0.1:9999"]) {
    assert.equal((await status({ host: GOOD_HOST, origin })).status, 403);
  }
});

test("the dev screen is allowed only in dev mode", async () => {
  const headers = { host: GOOD_HOST, origin: "http://127.0.0.1:5173" };
  assert.equal((await status(headers)).status, 403);
  assert.equal((await status(headers, createApp(db, claude, { dev: true }))).status, 200);
});

test("the server is limited to this computer", () => assert.equal(HOST, "127.0.0.1"));

test("a broken database is reported", async (t) => {
  t.mock.method(console, "error", () => {});
  const closed = openDatabase(path.join(dir, "closed.db"));
  closed.close();
  const response = await status({ host: GOOD_HOST }, createApp(closed, claude));
  assert.deepEqual(await response.json(), { server: true, database: false });
});

test("data survives reopening and migrations run once", () => {
  const file = path.join(dir, "reopen.db");
  const first = openDatabase(file);
  first.exec("INSERT INTO app_info VALUES ('marker', 'kept')");
  const version = schemaVersion(first);
  first.close();
  const second = openDatabase(file);
  assert.equal(second.prepare("SELECT value FROM app_info WHERE key = 'marker'").get()?.value, "kept");
  assert.equal(schemaVersion(second), version);
  second.close();
});

test("a failed migration changes nothing", () => {
  const migrations = path.join(dir, "bad-migrations");
  fs.mkdirSync(migrations);
  fs.writeFileSync(path.join(migrations, "001_bad.sql"), "CREATE TABLE half (id INTEGER); NOT SQL;");
  const memory = openDatabase(":memory:");
  memory.exec("PRAGMA user_version = 0");
  assert.throws(() => migrate(memory, migrations));
  assert.equal(schemaVersion(memory), 0);
  assert.equal(memory.prepare("SELECT name FROM sqlite_master WHERE name = 'half'").get(), undefined);
  memory.close();
});
