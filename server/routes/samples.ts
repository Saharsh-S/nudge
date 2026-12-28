import type { DatabaseSync } from "node:sqlite";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { CHANNELS, type Channel } from "../channels.ts";
import type { AvoidRule } from "../draftChecks.ts";
import { readNoteLimit } from "../drafts.ts";
import { readState, removeStaleEvidence } from "../profile.ts";
import { avoidRules } from "../rules.ts";
import { isUsed } from "../profileTypes.ts";

export type Sample = { id: number; channel: Channel; text: string };
export type Setup = {
  samples: Sample[];
  aboutMe: string;
  privacyAccepted: boolean;
  connected: boolean;
  /** Whether a voice profile has been approved. */
  voiceReady: boolean;
  noteLimit: number;
  /** "Things to avoid" in use, from the approved voice profile and from rules. */
  avoid: AvoidRule[];
};

export const MAX_SAMPLE_LENGTH = 20_000;
export const MAX_ABOUT_LENGTH = 10_000;
const MAX_PER_PASTE = 50;

const Text = z.string().trim().min(1).max(MAX_SAMPLE_LENGTH);
const NewSamples = z.object({ channel: z.enum(CHANNELS), texts: z.array(Text).min(1).max(MAX_PER_PASTE) });
const SampleEdit = z.object({ channel: z.enum(CHANNELS), text: Text });
const AboutMe = z.object({ text: z.string().trim().max(MAX_ABOUT_LENGTH) });
const Id = z.coerce.number().int().positive();

const BAD_SAMPLE = `Each sample needs some text, up to ${MAX_SAMPLE_LENGTH.toLocaleString("en-US")} characters, with at most ${MAX_PER_PASTE} at a time.`;
const BAD_ABOUT = `About me can be up to ${MAX_ABOUT_LENGTH.toLocaleString("en-US")} characters.`;
const MISSING = "That sample no longer exists. Reload the page.";

const readJson = (c: Context): Promise<unknown> => c.req.json().catch(() => null);

export const privacyAccepted = (db: DatabaseSync): boolean =>
  db.prepare("SELECT 1 FROM app_info WHERE key = 'privacy_accepted_at'").get() !== undefined;

export const readAboutMe = (db: DatabaseSync): string =>
  String(db.prepare("SELECT text FROM about_me").get()?.text ?? "");

export function samplesRoutes(db: DatabaseSync, connected: () => boolean) {
  const routes = new Hono();

  /** Clears removed text from profile examples and from SQLite's write-ahead file. */
  function forgetOldText() {
    removeStaleEvidence(db);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  routes.get("/setup", (c) => {
    const active = readState(db).active;
    const avoid: AvoidRule[] = (active?.traits ?? [])
      .filter((trait) => trait.section === "avoid" && isUsed(trait))
      .map(({ channel, text }) => ({ channel, text }))
      .concat(avoidRules(db));
    const setup: Setup = {
      samples: db.prepare("SELECT id, channel, text FROM samples ORDER BY id DESC").all() as Sample[],
      aboutMe: readAboutMe(db),
      privacyAccepted: privacyAccepted(db),
      connected: connected(),
      voiceReady: active !== null,
      noteLimit: readNoteLimit(db),
      avoid,
    };
    return c.json(setup);
  });

  routes.post("/privacy", (c) => {
    db.prepare("INSERT OR IGNORE INTO app_info VALUES ('privacy_accepted_at', ?)").run(new Date().toISOString());
    return c.body(null, 204);
  });

  routes.post("/samples", async (c) => {
    const body = NewSamples.safeParse(await readJson(c));
    if (!body.success) return c.json({ error: BAD_SAMPLE }, 400);
    const insert = db.prepare("INSERT INTO samples (channel, text) VALUES (?, ?)");
    // All or nothing, so a failed save never leaves half a paste behind.
    db.exec("BEGIN");
    try {
      for (const text of body.data.texts) insert.run(body.data.channel, text);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return c.body(null, 204);
  });

  routes.put("/samples/:id", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const body = SampleEdit.safeParse(await readJson(c));
    if (!id.success) return c.json({ error: MISSING }, 404);
    if (!body.success) return c.json({ error: BAD_SAMPLE }, 400);
    const { changes } = db
      .prepare("UPDATE samples SET channel = ?, text = ? WHERE id = ?")
      .run(body.data.channel, body.data.text, id.data);
    forgetOldText();
    return changes ? c.body(null, 204) : c.json({ error: MISSING }, 404);
  });

  routes.delete("/samples/:id", (c) => {
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: MISSING }, 404);
    db.prepare("DELETE FROM samples WHERE id = ?").run(id.data);
    forgetOldText();
    return c.body(null, 204);
  });

  routes.put("/about-me", async (c) => {
    const body = AboutMe.safeParse(await readJson(c));
    if (!body.success) return c.json({ error: BAD_ABOUT }, 400);
    db.prepare(
      `INSERT INTO about_me (id, text, updated_at) VALUES (1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`,
    ).run(body.data.text, new Date().toISOString());
    return c.body(null, 204);
  });

  return routes;
}
