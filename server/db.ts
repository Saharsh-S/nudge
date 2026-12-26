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
  for (let version = current + 1; version <= files.length; version++) {
    const sql = fs.readFileSync(path.join(dir, files[version - 1]!), "utf8");
    db.exec("BEGIN");
    try {
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${version}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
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
