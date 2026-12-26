// Tests for Spec 12: Backups, restore, full export, Delete all my data, and message-free log.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { createAiClients } from "../server/ai/client.ts";
import { logFailure, logReply, setLogSink } from "../server/ai/log.ts";
import { createApp } from "../server/app.ts";
import { createAppLogger } from "../server/appLog.ts";
import {
  backupsDirFor,
  createBackup,
  listBackups,
  MAX_BACKUPS,
  verifySqliteFile,
} from "../server/backups.ts";
import { PORT } from "../server/config.ts";
import { createManagedDatabase } from "../server/db.ts";
import type { Setup } from "../server/routes/samples.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-s12-"));
after(() => {
  setLogSink(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  for (const level of ["log", "error"] as const) {
    mock.method(console, level, () => {});
  }
});
afterEach(() => {
  setLogSink(null);
  mock.restoreAll();
});

let count = 0;
function makeEnv() {
  const root = path.join(dir, String(++count));
  const dataDir = path.join(root, "data");
  const keyDir = path.join(root, "keys");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(keyDir, { recursive: true });

  const dbFile = path.join(dataDir, "coffeechat.db");
  const managed = createManagedDatabase(dbFile);
  const logger = createAppLogger(dataDir);

  // Simulate Electron safeStorage key files alongside in-memory SDK clients.
  const keyFiles = ["claude-key", "openai-key", "gemini-key"].map((name) => path.join(keyDir, name));
  for (const file of keyFiles) fs.writeFileSync(file, "encrypted-key-bytes");

  const ai = createAiClients({
    claude: new Anthropic({ apiKey: "sk-ant-secret-key-999", maxRetries: 0 }),
    openai: null,
    gemini: null,
  });
  ai.setKey("openai", "sk-openai-secret-key-888");
  ai.setKey("gemini", "AIzaSecretGeminiKey777");

  const onDeleteKeys = () => {
    for (const file of keyFiles) fs.rmSync(file, { force: true });
  };

  const app = createApp(managed.db, ai, {
    connected: () => ai.hasKey(ai.selection.provider),
    managed,
    logger,
    onDeleteKeys,
  });

  const req = (method: string, url: string, body?: unknown) =>
    app.request(url, {
      method,
      headers: {
        host: `localhost:${PORT}`,
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });

  return { root, dataDir, dbFile, managed, logger, ai, keyFiles, app, req };
}

test("daily backups run once per day, verify integrity, and keep only the last 14", async () => {
  const { dbFile, managed, logger } = makeEnv();
  try {
    const day1 = new Date("2026-01-01T09:00:00Z");
    const first = await createBackup(managed, { now: day1, dailyOnly: true, logger });
    assert.ok(first);
    assert.equal(first.name, "coffeechat-2026-01-01.db");
    assert.equal(verifySqliteFile(path.join(backupsDirFor(dbFile), first.name)), true);

    // Second dailyOnly call on the same UTC date is a no-op.
    const dup = await createBackup(managed, { now: new Date("2026-01-01T18:30:00Z"), dailyOnly: true, logger });
    assert.equal(dup, null);

    // Manual backup on the same day creates a timestamped copy.
    const manual = await createBackup(managed, { now: new Date("2026-01-01T18:30:45Z"), dailyOnly: false, logger });
    assert.ok(manual);
    assert.equal(manual.name, "coffeechat-2026-01-01-183045.db");

    // Create 17 more daily backups -> total would exceed 14, so only the newest 14 remain.
    for (let day = 2; day <= 18; day++) {
      const stamp = new Date(`2026-01-${String(day).padStart(2, "0")}T10:00:00Z`);
      const created = await createBackup(managed, { now: stamp, dailyOnly: true, logger });
      assert.ok(created);
    }

    const remaining = listBackups(dbFile);
    assert.equal(remaining.length, MAX_BACKUPS);
    assert.equal(remaining[0]!.name, "coffeechat-2026-01-18.db");
    assert.equal(remaining.at(-1)!.name, "coffeechat-2026-01-05.db");
    assert.equal(fs.existsSync(path.join(backupsDirFor(dbFile), "coffeechat-2026-01-01.db")), false);
  } finally {
    managed.close();
  }
});

test("backup and restore close the live database handle before touching files (Windows-safe)", async () => {
  const { dbFile, managed } = makeEnv();
  try {
    let walExistsDuringCopy = true;
    // Write a row so SQLite produces WAL activity before checkpointing.
    managed.db.prepare("INSERT INTO app_info VALUES ('probe', 'ok') ON CONFLICT (key) DO UPDATE SET value = 'ok'").run();

    await managed.withClosed((file) => {
      // After closing with TRUNCATE checkpoint, the WAL file is either gone or 0 bytes.
      const wal = `${file}-wal`;
      walExistsDuringCopy = fs.existsSync(wal) && fs.statSync(wal).size > 0;
    });
    assert.equal(walExistsDuringCopy, false);

    // After reopening, queries still work through the same proxy.
    const row = managed.db.prepare("SELECT value FROM app_info WHERE key = 'probe'").get() as { value: string };
    assert.equal(row.value, "ok");
    assert.equal(fs.existsSync(dbFile), true);
  } finally {
    managed.close();
  }
});

test("a backup can be restored end-to-end, while invalid or damaged backups are rejected safely", async () => {
  const { dbFile, managed, req } = makeEnv();
  try {
    // Seed initial user data.
    assert.equal((await req("POST", "/api/privacy")).status, 204);
    assert.equal((await req("PUT", "/api/about-me", { text: "Original bio from day one" })).status, 204);
    const sampleRes = await req("POST", "/api/samples", {
      channel: "email",
      texts: ["Hey Maya — loved your talk on distributed tracing. Free for a quick 15-min chat?"],
    });
    assert.equal(sampleRes.status, 204);
    const initialSetup = (await (await req("GET", "/api/setup")).json()) as Setup;
    assert.equal(initialSetup.samples.length, 1);
    const sampleId = initialSetup.samples[0]!.id;

    // Take a backup via the HTTP API.
    const backupRes = await req("POST", "/api/data/backups");
    assert.equal(backupRes.status, 200);
    const { created } = (await backupRes.json()) as { created: { name: string } };
    assert.ok(created.name);

    // Mutate the live database after the backup.
    assert.equal((await req("PUT", "/api/about-me", { text: "Changed bio after backup" })).status, 204);
    assert.equal((await req("DELETE", `/api/samples/${sampleId}`)).status, 204);
    assert.equal(
      (
        await req("POST", "/api/samples", {
          channel: "linkedin_message",
          texts: ["Post-backup sample that should vanish"],
        })
      ).status,
      204,
    );

    const mutated = (await (await req("GET", "/api/setup")).json()) as Setup;
    assert.equal(mutated.aboutMe, "Changed bio after backup");
    assert.equal(mutated.samples.length, 1);
    assert.match(mutated.samples[0]!.text, /Post-backup sample/);

    // Reject path traversal and damaged backups without harming live data.
    assert.equal((await req("POST", "/api/data/restore", { name: "../coffeechat.db" })).status, 400);
    const corruptName = "coffeechat-2025-01-01.db";
    fs.writeFileSync(path.join(backupsDirFor(dbFile), corruptName), "not a sqlite file");
    const corruptRes = await req("POST", "/api/data/restore", { name: corruptName });
    assert.equal(corruptRes.status, 400);
    assert.match(((await corruptRes.json()) as { error: string }).error, /damaged/i);

    // Restore the good backup.
    const restoreRes = await req("POST", "/api/data/restore", { name: created.name });
    assert.equal(restoreRes.status, 200);

    // Verify original data is completely restored and subsequent writes still work.
    const restored = (await (await req("GET", "/api/setup")).json()) as Setup;
    assert.equal(restored.aboutMe, "Original bio from day one");
    assert.equal(restored.samples.length, 1);
    assert.match(restored.samples[0]!.text, /distributed tracing/);

    assert.equal((await req("PUT", "/api/about-me", { text: "Fresh edit after restore" })).status, 204);
    const afterEdit = (await (await req("GET", "/api/setup")).json()) as Setup;
    assert.equal(afterEdit.aboutMe, "Fresh edit after restore");
  } finally {
    managed.close();
  }
});

test("full export returns all local user data as JSON and never includes API keys", async () => {
  const { managed, req } = makeEnv();
  try {
    assert.equal((await req("POST", "/api/privacy")).status, 204);
    assert.equal((await req("PUT", "/api/about-me", { text: "CS student building developer tools" })).status, 204);
    assert.equal(
      (
        await req("POST", "/api/samples", {
          channel: "email",
          texts: ["Hi Sam — noticed your work on compiler diagnostics, would love to chat for 15 mins."],
        })
      ).status,
      204,
    );

    const res = await req("GET", "/api/data/export");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-disposition") ?? "", /attachment; filename="coffeechat-export-\d{4}-\d{2}-\d{2}\.json"/);

    const raw = await res.text();
    assert.doesNotMatch(raw, /sk-ant-secret-key-999/);
    assert.doesNotMatch(raw, /sk-openai-secret-key-888/);
    assert.doesNotMatch(raw, /AIzaSecretGeminiKey777/);

    const exported = JSON.parse(raw) as {
      exportedAt: string;
      schemaVersion: number;
      aboutMe: string;
      samples: { text: string }[];
      trial: { sentCount: number };
      agent: { provider: string; model: string };
    };
    assert.ok(exported.exportedAt);
    assert.ok(exported.schemaVersion >= 7);
    assert.equal(exported.aboutMe, "CS student building developer tools");
    assert.equal(exported.samples.length, 1);
    assert.equal(exported.trial.sentCount, 0);
    assert.equal(exported.agent.provider, "claude");
  } finally {
    managed.close();
  }
});

test("Delete all my data requires confirmation, removes database, backups, log, and saved API keys", async () => {
  const { dbFile, managed, logger, ai, keyFiles, req } = makeEnv();
  try {
    assert.equal((await req("POST", "/api/privacy")).status, 204);
    assert.equal((await req("PUT", "/api/about-me", { text: "Private bio to be erased" })).status, 204);
    assert.equal((await req("POST", "/api/data/backups")).status, 200);

    // Pre-delete: database, backups folder, log file, and saved API keys all exist.
    assert.equal(fs.existsSync(dbFile), true);
    assert.equal(fs.existsSync(backupsDirFor(dbFile)), true);
    assert.equal(fs.existsSync(logger.file), true);
    for (const file of keyFiles) assert.equal(fs.existsSync(file), true);
    assert.equal(ai.hasKey("claude"), true);
    assert.equal(ai.hasKey("openai"), true);
    assert.equal(ai.hasKey("gemini"), true);

    // Rejects missing or wrong confirmation string.
    assert.equal((await req("POST", "/api/data/delete", {})).status, 400);
    assert.equal((await req("POST", "/api/data/delete", { confirm: "delete" })).status, 400);
    assert.equal(fs.existsSync(dbFile), true);

    // With exact confirmation, everything is removed on disk and in memory.
    const delRes = await req("POST", "/api/data/delete", { confirm: "DELETE" });
    assert.equal(delRes.status, 204);

    assert.equal(fs.existsSync(dbFile), false);
    assert.equal(fs.existsSync(`${dbFile}-wal`), false);
    assert.equal(fs.existsSync(`${dbFile}-shm`), false);
    assert.equal(fs.existsSync(backupsDirFor(dbFile)), false);
    assert.equal(fs.existsSync(logger.file), false);
    for (const file of keyFiles) assert.equal(fs.existsSync(file), false);

    assert.equal(ai.claude.apiKey, null);
    assert.equal(ai.claude.authToken, null);
    assert.equal(ai.openai, null);
    assert.equal(ai.gemini, null);

    // Subsequent UI reload opens a clean empty database rather than crashing.
    const fresh = (await (await req("GET", "/api/setup")).json()) as Setup;
    assert.equal(fresh.privacyAccepted, false);
    assert.equal(fresh.aboutMe, "");
    assert.deepEqual(fresh.samples, []);
  } finally {
    managed.close();
  }
});

test("readable activity log records operational events with zero message text or API keys", async () => {
  const { managed, req } = makeEnv();
  try {
    const secretSample = "ULTRA_SECRET_MESSAGE_BODY_XYZ";
    const secretBio = "ULTRA_SECRET_ABOUT_ME_ABC";
    await req("PUT", "/api/about-me", { text: secretBio });
    await req("POST", "/api/samples", { channel: "email", texts: [secretSample] });
    const backup = (await (await req("POST", "/api/data/backups")).json()) as { created: { name: string } };
    await req("POST", "/api/data/restore", { name: backup.created.name });
    await req("GET", "/api/data/export");

    // Emit AI reply & error events (passing a cause with a fake key & message text).
    logReply("draft", {
      provider: "claude",
      model: "claude-sonnet-4-6",
      usage: { input_tokens: 420, output_tokens: 95 },
      stop_reason: "end_turn",
    });
    logFailure(
      "draft",
      new Error(`401 failed with sk-ant-secret-key-999 while sending "${secretSample}"`),
      "claude",
    );

    const logRes = await req("GET", "/api/data/log");
    assert.equal(logRes.status, 200);
    const { lines } = (await logRes.json()) as { lines: string[] };
    const joined = lines.join("\n");

    assert.match(joined, /backup\s+Saved backup/);
    assert.match(joined, /restore\s+Restored backup/);
    assert.match(joined, /export\s+Exported full data/);
    assert.match(joined, /ai\s+\[claude\] draft claude-sonnet-4-6 in=420 out=95/);
    assert.match(joined, /error\s+\[claude\] draft failed:/);

    assert.doesNotMatch(joined, /ULTRA_SECRET_MESSAGE_BODY_XYZ/);
    assert.doesNotMatch(joined, /ULTRA_SECRET_ABOUT_ME_ABC/);
    assert.doesNotMatch(joined, /sk-ant-secret-key-999/);
    assert.doesNotMatch(joined, /sk-openai-secret-key-888/);
    assert.doesNotMatch(joined, /AIzaSecretGeminiKey777/);
  } finally {
    managed.close();
  }
});
