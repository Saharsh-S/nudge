import type { DatabaseSync } from "node:sqlite";
import type { AiClient } from "./ai/client.ts";
import { findAngles } from "./ai/findAngles.ts";
import type { Activity } from "./nextStep.ts";
import { saveFound, verifyFound } from "./prospects.ts";
import { privacyAccepted, readAboutMe } from "./routes/samples.ts";

/** Saves someone to look at later. Reasons are found in the background. */
export function saveForLater(db: DatabaseSync, text: string): number {
  return Number(
    db
      .prepare("INSERT INTO prospects (name, role, company, source_text, prep, saved_for_later) VALUES ('', '', '', ?, 'pending', 1)")
      .run(text).lastInsertRowid,
  );
}

export function retryPrep(db: DatabaseSync, id: number): boolean {
  return db.prepare("UPDATE prospects SET prep = 'pending', prep_problem = '' WHERE id = ? AND prep = 'failed'").run(id).changes > 0;
}

/**
 * Finds reasons for people saved for later, one at a time. Never writes a message.
 * Calling it again while it's working is harmless, and it does nothing until the agent is connected.
 */
export function createPreparer(db: DatabaseSync, claude: AiClient, activity: Activity): () => Promise<void> {
  let working: Promise<void> | null = null;

  async function work() {
    while (privacyAccepted(db) && activity.connected()) {
      const next = db.prepare("SELECT id, source_text AS source FROM prospects WHERE prep = 'pending' ORDER BY id LIMIT 1").get();
      if (!next) return;
      const id = Number(next.id);
      const source = String(next.source);
      const aboutMe = readAboutMe(db);
      const reply = await findAngles(claude, source, aboutMe, new AbortController().signal);
      // They may have been deleted, or searched again by hand, in the meantime.
      const waiting = db.prepare("SELECT 1 FROM prospects WHERE id = ? AND prep = 'pending' AND source_text = ?").get(id, source);
      if (!waiting) continue;
      if (reply && "found" in reply) saveFound(db, verifyFound(reply.found, source, aboutMe), source, id);
      else {
        db.prepare("UPDATE prospects SET prep = 'failed', prep_problem = ? WHERE id = ?").run(
          reply?.message ?? "I couldn't finish looking.",
          id,
        );
      }
      activity.onChange();
    }
  }

  return () =>
    (working ??= work()
      .catch((error) => console.error("Finding reasons ahead failed:", (error as Error).message))
      .finally(() => {
        working = null;
      }));
}
