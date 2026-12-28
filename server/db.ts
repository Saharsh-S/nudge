import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS_DIR = path.join(import.meta.dirname, "migrations");

export function openDatabase(file: string): DatabaseSync {
  // Personal data: on Mac, only this user can open the folder. Windows ignores `mode`, and
  // the folder is private there when the project is inside the user's own folder.
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;");
    migrate(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Applies files named 001_name.sql, 002_name.sql... once each, in order. */
export function migrate(db: DatabaseSync, dir = MIGRATIONS_DIR): void {
  const files = fs.readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
  files.forEach((name, index) => {
    if (!/^\d{3}_/.test(name) || Number(name.slice(0, 3)) !== index + 1) {
      throw new Error(`Migration files must be numbered in order without gaps: ${name}`);
    }
  });

  const current = schemaVersion(db);
  if (current > files.length) {
    throw new Error("This database was made by a newer version of the app.");
  }
  if (current === files.length) return;
  // Rebuilding a table drops the old one, which would delete everything that refers to it.
  // This setting can't change inside a transaction, so it's off for all of them and checked before each is kept.
  const enforced = Number(db.prepare("PRAGMA foreign_keys").get()!.foreign_keys);
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    for (let version = current + 1; version <= files.length; version++) {
      const sql = fs.readFileSync(path.join(dir, files[version - 1]!), "utf8");
      db.exec("BEGIN");
      try {
        db.exec(sql);
        if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error(`Update ${version} would break saved data.`);
        db.exec(`PRAGMA user_version = ${version}`);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
  } finally {
    db.exec(`PRAGMA foreign_keys = ${enforced}`);
  }
}

export function schemaVersion(db: DatabaseSync): number {
  return Number(db.prepare("PRAGMA user_version").get()!.user_version);
}

/** Runs all of `work`, or none of it. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export type ManagedDatabase = {
  /** Absolute path to the SQLite database file. */
  file: string;
  /** Proxy that always forwards to the currently open DatabaseSync (reopening lazily if deleted). */
  db: DatabaseSync;
  /**
   * Checkpoints WAL and closes the database before running `work` (Windows locks open DB files),
   * then reopens the database unless `reopen` is false (used by full data deletion).
   */
  withClosed: <T>(work: (file: string) => T | Promise<T>, options?: { reopen?: boolean }) => Promise<T>;
  /** Closes the active handle if currently open. */
  close: () => void;
};

/**
 * Wraps a SQLite file in a transparent Proxy so backups, restores, and full deletes can safely
 * close the file handle first on both Mac and Windows, then reopen seamlessly.
 */
export function createManagedDatabase(file: string): ManagedDatabase {
  let current: DatabaseSync | null = openDatabase(file);

  function ensureOpen(): DatabaseSync {
    if (!current) current = openDatabase(file);
    return current;
  }

  function closeNow(): void {
    if (!current) return;
    try {
      current.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      // Ignore checkpoint errors if already closed or damaged.
    }
    try {
      current.close();
    } finally {
      current = null;
    }
  }

  const proxy = new Proxy({} as DatabaseSync, {
    get(_target, prop) {
      if (prop === "close") return closeNow;
      const active = ensureOpen();
      const value = Reflect.get(active, prop, active);
      return typeof value === "function" ? value.bind(active) : value;
    },
  });

  return {
    file,
    db: proxy,
    close: closeNow,
    async withClosed<T>(work: (dbFile: string) => T | Promise<T>, { reopen = true } = {}): Promise<T> {
      closeNow();
      try {
        return await work(file);
      } finally {
        if (reopen) current = openDatabase(file);
      }
    },
  };
}
