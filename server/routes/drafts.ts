import type { DatabaseSync } from "node:sqlite";
import type Anthropic from "@anthropic-ai/sdk";
import { Hono } from "hono";
import { z } from "zod";
import { INVALID } from "../ai/errors.ts";
import type { AiEvent } from "../ai/events.ts";
import { streamEvents } from "../ai/respond.ts";
import { type Brief, writeDraft } from "../ai/writeDraft.ts";
import { CHANNELS } from "../channels.ts";
import { editDraft, pickSamples, readNoteLimit, recentBodies, saveDraftText, saveNoteLimit } from "../drafts.ts";
import {
  MAX_BODY_LENGTH,
  MAX_NOTE_LIMIT,
  MAX_SUBJECT_LENGTH,
  MIN_NOTE_LIMIT,
  splitDraft,
} from "../draftTypes.ts";
import type { Activity } from "../nextStep.ts";
import { readSamples, readState } from "../profile.ts";
import { readProspect } from "../prospects.ts";
import { privacyAccepted, readAboutMe } from "./samples.ts";

const WriteRequest = z.object({ channel: z.enum(CHANNELS) });
// Not trimmed, because this saves while the user is still typing.
const Edit = z.object({ subject: z.string().max(MAX_SUBJECT_LENGTH), body: z.string().max(MAX_BODY_LENGTH) });
const NoteLimit = z.object({ limit: z.number().int().min(MIN_NOTE_LIMIT).max(MAX_NOTE_LIMIT) });
const Id = z.coerce.number().int().positive().catch(0);
const GONE = "That person is no longer saved.";

export function draftRoutes(db: DatabaseSync, claude: Anthropic, activity: Activity) {
  const routes = new Hono();

  /** Saves only a finished draft, so a failure or Cancel leaves the last one alone. */
  async function* write(id: number, angleId: number, brief: Brief, signal: AbortSignal): AsyncGenerator<AiEvent> {
    activity.drafting = { name: brief.person.name };
    activity.onChange();
    try {
      let reply = "";
      for await (const event of writeDraft(claude, brief, signal)) {
        if (event.type === "text") reply += event.text;
        if (event.type === "done") {
          const text = splitDraft(brief.channel, reply);
          if (!text.body) {
            yield INVALID;
            return;
          }
          if (!saveDraftText(db, id, angleId, brief.channel, text)) {
            yield { type: "error", code: "unknown", message: GONE };
            return;
          }
        }
        yield event;
      }
    } finally {
      activity.drafting = null;
      activity.onChange();
    }
  }

  // Answers with a stream of AiEvents.
  routes.post("/prospects/:id/drafts", async (c) => {
    const body = WriteRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Choose email or LinkedIn." }, 400);
    if (!privacyAccepted(db)) return c.json({ error: "Read and accept the privacy notice first." }, 400);
    const prospect = readProspect(db, Id.parse(c.req.param("id")));
    if (!prospect) return c.json({ error: GONE }, 404);
    const angle = prospect.angles.find(({ chosen }) => chosen);
    if (!angle) return c.json({ error: "Pick a reason to reach out first." }, 400);
    const { active } = readState(db);
    if (!active) return c.json({ error: "Approve your voice profile first, under Voice." }, 400);
    if (activity.drafting) return c.json({ error: "I'm still writing the last one. Give me a moment." }, 409);

    const { channel } = body.data;
    const brief: Brief = {
      channel,
      noteLimit: readNoteLimit(db),
      person: prospect,
      angle,
      aboutMe: readAboutMe(db),
      traits: active.traits,
      samples: pickSamples(readSamples(db), channel),
      earlier: recentBodies(db, prospect.id),
    };
    return streamEvents((signal) => write(prospect.id, angle.id, brief, signal));
  });

  routes.put("/drafts/:id", async (c) => {
    const body = Edit.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "That's too long to save." }, 400);
    return editDraft(db, Id.parse(c.req.param("id")), body.data)
      ? c.body(null, 204)
      : c.json({ error: "That draft is no longer saved." }, 404);
  });

  routes.put("/note-limit", async (c) => {
    const body = NoteLimit.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: `Choose between ${MIN_NOTE_LIMIT} and ${MAX_NOTE_LIMIT} characters.` }, 400);
    saveNoteLimit(db, body.data.limit);
    return c.body(null, 204);
  });

  return routes;
}
