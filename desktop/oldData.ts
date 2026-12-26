import fs from "node:fs";
import path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

const NAME = "coffeechat.db";

/**
 * Copies data saved by earlier versions, which kept it in the project folder. Does nothing if this
 * computer already has data in the new place. The old copy is left alone.
 */
export async function importOldData(oldDir: string, newDir: string): Promise<boolean> {
  const from = path.join(oldDir, NAME);
  const to = path.join(newDir, NAME);
  if (fs.existsSync(to) || !fs.existsSync(from)) return false;

  fs.mkdirSync(newDir, { recursive: true, mode: 0o700 });
  const unfinished = `${to}.importing`;
  fs.rmSync(unfinished, { force: true });
  const source = new DatabaseSync(from);
  try {
    await backup(source, unfinished);
  } finally {
    source.close();
  }
  const copy = new DatabaseSync(unfinished);
  const result = copy.prepare("PRAGMA integrity_check").get()?.integrity_check;
  copy.close();
  if (result !== "ok") {
    fs.rmSync(unfinished, { force: true });
    throw new Error(`Your earlier data in ${oldDir} couldn't be copied. It hasn't been changed.`);
  }
  // Only a complete, checked copy ever gets the real name.
  fs.renameSync(unfinished, to);
  return true;
}
