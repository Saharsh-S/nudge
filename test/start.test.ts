import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

test("the server starts, explains a busy port, and stops cleanly", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-"));
  process.env.COFFEECHAT_DATA_DIR = dir;
  process.env.COFFEECHAT_PORT = "4397";
  const { startServer } = await import("../server/start.ts");
  const first = await startServer();
  assert.equal((await fetch(`${first.url}/api/status`)).status, 200);
  await assert.rejects(startServer(), /Port 4397 is already in use/);
  first.stop();
  const again = await startServer(); // The port was released.
  again.stop();
  fs.rmSync(dir, { recursive: true }); // On Windows this fails if the database is still open.
});
