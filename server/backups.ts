import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AppLogger } from "./appLog.ts";
import { readAgentSelection } from "./ai/client.ts";
import { type ManagedDatabase, openDatabase, schemaVersion } from "./db.ts";
import { readState } from "./profile.ts";
import { readNotes } from "./followUps.ts";
import { readProspect, recentProspects } from "./prospects.ts";
import { readAboutMe } from "./routes/samples.ts";
import { readRules } from "./rules.ts";
import { readProspectEvents } from "./tracker.ts";
import { readTrialSummary } from "./trial.ts";

export const MAX_BACKUPS = 14;

/** Matches daily (coffeechat-YYYY-MM-DD.db) and timestamped manual backups (coffeechat-YYYY-MM-DD-HHMMSS.db). */
const BACKUP_NAME_RE = /^coffeechat-\d{4}-\d{2}-\d{2}(?:-\d{6})?\.db$/;

export type BackupInfo = {
  name: string;
  createdAt: string;
  sizeBytes: number;
};

export function backupsDirFor(dbFile: string): string {
  return path.join(path.dirname(dbFile), "backups");
}

function dayStamp(date: Date): string {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function timeStamp(date: Date): string {
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mi = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return `${hh}${mi}${ss}`;
}

/** Verifies a closed SQLite file passes integrity_check, closing its check handle immediately. */
export function verifySqliteFile(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  let check: DatabaseSync | null = null;
  try {
    check = new DatabaseSync(filePath, { readOnly: true });
    const row = check.prepare("PRAGMA integrity_check").get();
    return row?.integrity_check === "ok";
  } catch {
    return false;
  } finally {
    try {
      check?.close();
    } catch {
      // Already closed.
    }
  }
}

/** Lists valid backup files newest first. */
export function listBackups(dbFile: string): BackupInfo[] {
  const dir = backupsDirFor(dbFile);
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir).filter((name) => BACKUP_NAME_RE.test(name));
  const infos: BackupInfo[] = [];
  for (const name of entries) {
    try {
      const stat = fs.statSync(path.join(dir, name));
      if (!stat.isFile()) continue;
      infos.push({ name, createdAt: stat.mtime.toISOString(), sizeBytes: stat.size });
    } catch {
      // Skip files that disappeared concurrently.
    }
  }
  return infos.sort((a, b) => b.name.localeCompare(a.name));
}

/** Keeps only the newest `maxKeep` backups (default 14). */
export function pruneBackups(dbFile: string, maxKeep = MAX_BACKUPS): string[] {
  const dir = backupsDirFor(dbFile);
  const all = listBackups(dbFile);
  const removed: string[] = [];
  for (const old of all.slice(maxKeep)) {
    fs.rmSync(path.join(dir, old.name), { force: true });
    removed.push(old.name);
  }
  return removed;
}

/**
 * Creates a backup by closing the live database first (Windows-safe), copying the closed file,
 * verifying integrity, renaming atomically, and pruning to keep the last 14 backups.
 */
export async function createBackup(
  managed: ManagedDatabase,
  { now = new Date(), dailyOnly = false, maxKeep = MAX_BACKUPS, logger }: {
    now?: Date;
    dailyOnly?: boolean;
    maxKeep?: number;
    logger?: AppLogger;
  } = {},
): Promise<BackupInfo | null> {
  const dir = backupsDirFor(managed.file);
  const dailyName = `coffeechat-${dayStamp(now)}.db`;
  const dailyPath = path.join(dir, dailyName);

  if (!fs.existsSync(managed.file)) return null;
  if (dailyOnly && fs.existsSync(dailyPath)) return null;

  let targetName = dailyName;
  if (fs.existsSync(dailyPath)) {
    targetName = `coffeechat-${dayStamp(now)}-${timeStamp(now)}.db`;
  }
  const targetPath = path.join(dir, targetName);
  const tempPath = `${targetPath}.tmp`;

  const created = await managed.withClosed((dbFile) => {
    if (!fs.existsSync(dbFile)) return null;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.rmSync(tempPath, { force: true });
    fs.copyFileSync(dbFile, tempPath);
    if (!verifySqliteFile(tempPath)) {
      fs.rmSync(tempPath, { force: true });
      throw new Error("The backup file failed integrity checks, so it wasn't kept.");
    }
    fs.rmSync(targetPath, { force: true });
    fs.renameSync(tempPath, targetPath);
    pruneBackups(dbFile, maxKeep);
    const stat = fs.statSync(targetPath);
    return { name: targetName, createdAt: stat.mtime.toISOString(), sizeBytes: stat.size };
  });

  if (created) logger?.write("backup", `Saved ${dailyOnly ? "daily " : ""}backup (${created.name})`);
  return created;
}

/**
 * Restores a named backup safely on both Mac and Windows:
 * verifies the backup first, closes the live database, swaps files atomically with a rollback copy,
 * and reopens (applying any migrations cleanly).
 */
export async function restoreBackup(
  managed: ManagedDatabase,
  backupName: string,
  { logger }: { logger?: AppLogger } = {},
): Promise<void> {
  if (!BACKUP_NAME_RE.test(backupName)) {
    throw new Error("That backup name isn't valid.");
  }
  const dir = backupsDirFor(managed.file);
  const sourcePath = path.join(dir, backupName);
  if (!fs.existsSync(sourcePath)) {
    throw new Error("That backup file no longer exists.");
  }
  if (!verifySqliteFile(sourcePath)) {
    throw new Error("That backup file is damaged, so your current data wasn't changed.");
  }

  await managed.withClosed((dbFile) => {
    const rollbackPath = `${dbFile}.before-restore`;
    const stagingPath = `${dbFile}.restoring`;
    fs.rmSync(rollbackPath, { force: true });
    fs.rmSync(stagingPath, { force: true });

    // Remove WAL/SHM sidecars now that the DB handle is closed.
    fs.rmSync(`${dbFile}-wal`, { force: true });
    fs.rmSync(`${dbFile}-shm`, { force: true });

    fs.copyFileSync(sourcePath, stagingPath);
    if (fs.existsSync(dbFile)) fs.renameSync(dbFile, rollbackPath);

    try {
      fs.renameSync(stagingPath, dbFile);
      // Verify the restored copy opens and migrates cleanly before discarding the rollback copy.
      const testOpen = openDatabase(dbFile);
      testOpen.close();
      fs.rmSync(rollbackPath, { force: true });
    } catch (error) {
      fs.rmSync(dbFile, { force: true });
      fs.rmSync(`${dbFile}-wal`, { force: true });
      fs.rmSync(`${dbFile}-shm`, { force: true });
      if (fs.existsSync(rollbackPath)) fs.renameSync(rollbackPath, dbFile);
      throw error;
    }
  });

  logger?.write("restore", `Restored backup (${backupName})`);
}

/** Exports all user data as a structured JSON object (never includes API keys). */
export function exportAllData(db: DatabaseSync, { logger }: { logger?: AppLogger } = {}) {
  const samples = db.prepare("SELECT id, channel, text, created_at AS createdAt FROM samples ORDER BY id").all();
  const profileState = readState(db);
  const allProspectIds = db.prepare("SELECT id FROM prospects ORDER BY id").all() as { id: number }[];
  const prospects = allProspectIds
    .map(({ id }) => readProspect(db, id))
    .filter((p): p is NonNullable<typeof p> => p !== null)
    .map((p) => ({ ...p, events: readProspectEvents(db, p.id), notes: readNotes(db, p.id) }));
  const recent = recentProspects(db);
  const trial = readTrialSummary(db);
  const agent = readAgentSelection(db);

  logger?.write("export", `Exported full data (${samples.length} samples, ${prospects.length} prospects)`);
  return {
    exportedAt: new Date().toISOString(),
    schemaVersion: schemaVersion(db),
    agent,
    aboutMe: readAboutMe(db),
    samples,
    profile: profileState,
    rules: readRules(db),
    prospects,
    recentCount: recent.length,
    trial,
  };
}

/**
 * Permanently deletes the SQLite database (plus WAL/SHM), all backups, the activity log,
 * and invokes `onDeleteKeys` to remove saved encrypted API keys and clear in-memory keys.
 * Closes the database first so Windows never blocks deletion with file locks.
 */
export async function deleteAllData(
  managed: ManagedDatabase,
  { onDeleteKeys, logger }: { onDeleteKeys?: () => void | Promise<void>; logger?: AppLogger } = {},
): Promise<void> {
  await managed.withClosed(
    async (dbFile) => {
      fs.rmSync(dbFile, { force: true });
      fs.rmSync(`${dbFile}-wal`, { force: true });
      fs.rmSync(`${dbFile}-shm`, { force: true });
      fs.rmSync(backupsDirFor(dbFile), { recursive: true, force: true });
      logger?.clear();
      await onDeleteKeys?.();
    },
    { reopen: false },
  );
}
