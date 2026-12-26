import type { DatabaseSync } from "node:sqlite";
import type Anthropic from "@anthropic-ai/sdk";
import { Hono } from "hono";
import { z } from "zod";
import { INVALID } from "../ai/errors.ts";
import type { AiEvent } from "../ai/events.ts";
import { streamEvents } from "../ai/respond.ts";
import { rewriteDraft, rewriteSelection } from "../ai/rewriteDraft.ts";
import { type Brief, writeDraft } from "../ai/writeDraft.ts";
import { CHANNELS, type Channel } from "../channels.ts";
import {
  editDraft,
  pickSamples,
  readDraft,
  readDraftByChannel,
  readNoteLimit,
  recentBodies,
  recordActiveSeconds,
  restoreDraftVersion,
  saveDraftText,
  saveNoteLimit,
} from "../drafts.ts";
import {
  type DraftText,
  MAX_ACTIVE_SECONDS,
  MAX_BODY_LENGTH,
  MAX_INSTRUCTION_LENGTH,
  MAX_NOTE_LIMIT,
  MAX_SUBJECT_LENGTH,
  MIN_NOTE_LIMIT,
  preserveProtectedLines,
  replaceSelection,
  splitDraft,
} from "../draftTypes.ts";
import type { Activity } from "../nextStep.ts";
import { readSamples, readState } from "../profile.ts";
import { readProspect } from "../prospects.ts";
import { privacyAccepted, readAboutMe } from "./samples.ts";

const DraftTextSchema = z.object({
  subject: z.string().max(MAX_SUBJECT_LENGTH),
  body: z.string().max(MAX_BODY_LENGTH),
});

const WriteRequest = z.object({
  channel: z.enum(CHANNELS),
  mode: z.enum(["fresh", "rewrite", "continue"]).default("fresh"),
  instruction: z.string().max(MAX_INSTRUCTION_LENGTH).optional(),
  label: z.string().max(120).optional(),
  current: DraftTextSchema.optional(),
  replaceUserText: z.boolean().optional(),
});

const PartialSave = z.object({
  channel: z.enum(CHANNELS),
  subject: z.string().max(MAX_SUBJECT_LENGTH),
  body: z.string().max(MAX_BODY_LENGTH),
  instruction: z.string().max(120).optional(),
});

const SelectionRewrite = z.object({
  start: z.number().int().min(0),
  end: z.number().int().min(1),
  instruction: z.string().trim().min(1).max(MAX_INSTRUCTION_LENGTH),
  label: z.string().max(120).optional(),
  subject: z.string().max(MAX_SUBJECT_LENGTH),
  body: z.string().max(MAX_BODY_LENGTH),
});

// Not trimmed, because this saves while the user is still typing.
const Edit = z.object({
  subject: z.string().max(MAX_SUBJECT_LENGTH),
  body: z.string().max(MAX_BODY_LENGTH),
  activeSeconds: z.number().int().min(0).max(MAX_ACTIVE_SECONDS).optional(),
});

const ActiveTime = z.object({
  activeSeconds: z.number().int().min(0).max(MAX_ACTIVE_SECONDS),
});

const NoteLimit = z.object({ limit: z.number().int().min(MIN_NOTE_LIMIT).max(MAX_NOTE_LIMIT) });
const Id = z.coerce.number().int().positive().catch(0);
const GONE = "That person is no longer saved.";
const DRAFT_GONE = "That draft is no longer saved.";

export function draftRoutes(db: DatabaseSync, claude: Anthropic, activity: Activity) {
  const routes = new Hono();

  function buildBrief(
    prospect: NonNullable<ReturnType<typeof readProspect>>,
    angle: NonNullable<ReturnType<typeof readProspect>>["angles"][number],
    channel: Channel,
    traits: NonNullable<ReturnType<typeof readState>["active"]>["traits"],
  ): Brief {
    return {
      channel,
      noteLimit: readNoteLimit(db),
      person: prospect,
      angle,
      aboutMe: readAboutMe(db),
      traits,
      samples: pickSamples(readSamples(db), channel),
      earlier: recentBodies(db, prospect.id),
    };
  }

  /** Saves only a finished draft, so a failure or Cancel leaves the last one alone. */
  async function* runDraftStream(
    prospectId: number,
    angleId: number | null,
    brief: Brief,
    signal: AbortSignal,
    options: {
      mode: "fresh" | "rewrite" | "continue";
      instruction: string;
      label: string;
      current?: DraftText;
      keepLines: string[];
    },
  ): AsyncGenerator<AiEvent> {
    activity.drafting = { name: brief.person.name };
    activity.onChange();
    try {
      let reply = "";
      const stream =
        options.mode === "fresh"
          ? writeDraft(claude, brief, signal)
          : rewriteDraft(
              claude,
              brief,
              {
                current: options.current ?? { subject: "", body: "" },
                instruction: options.instruction,
                keepLines: options.keepLines,
                continued: options.mode === "continue",
              },
              signal,
            );
      for await (const event of stream) {
        if (event.type === "text") reply += event.text;
        if (event.type === "done") {
          const text = splitDraft(brief.channel, reply);
          if (!text.body) {
            yield INVALID;
            return;
          }
          const finalBody =
            options.keepLines.length > 0 && options.current
              ? preserveProtectedLines(text.body, options.current.body, options.keepLines)
              : text.body;
          const saved = saveDraftText(
            db,
            prospectId,
            angleId,
            brief.channel,
            { subject: text.subject, body: finalBody },
            {
              author: "ai",
              instruction: options.label || options.instruction,
              protectedLines: options.keepLines,
              edited: false,
            },
          );
          if (!saved) {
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

  /** Streams only the replacement text for a selection, then splices it verbatim into the draft. */
  async function* runSelectionStream(
    prospectId: number,
    angleId: number | null,
    brief: Brief,
    signal: AbortSignal,
    options: {
      subject: string;
      body: string;
      start: number;
      end: number;
      instruction: string;
      label: string;
      existingProtected: string[];
    },
  ): AsyncGenerator<AiEvent> {
    activity.drafting = { name: brief.person.name };
    activity.onChange();
    try {
      const before = options.body.slice(0, options.start);
      const selected = options.body.slice(options.start, options.end);
      const after = options.body.slice(options.end);
      let replacement = "";
      for await (const event of rewriteSelection(
        claude,
        brief,
        { before, selected, after, instruction: options.instruction },
        signal,
      )) {
        if (event.type === "text") replacement += event.text;
        if (event.type === "done") {
          const trimmed = replacement.trim();
          if (!trimmed) {
            yield INVALID;
            return;
          }
          // Preserve exact leading/trailing spaces of the selected span if Claude trimmed them.
          const lead = selected.match(/^\s*/)?.[0] ?? "";
          const trail = selected.match(/\s*$/)?.[0] ?? "";
          const spliced = replaceSelection(options.body, { start: options.start, end: options.end }, `${lead}${trimmed}${trail}`);
          const remainingProtected = options.existingProtected.filter((line) => spliced.includes(line));
          const saved = saveDraftText(
            db,
            prospectId,
            angleId,
            brief.channel,
            { subject: options.subject, body: spliced },
            {
              author: "ai",
              instruction: options.label || `Selection: ${options.instruction}`,
              protectedLines: remainingProtected,
              edited: false,
            },
          );
          if (!saved) {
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

  // Answers with a stream of AiEvents (fresh write, full rewrite, or mid-stream continue/redirect).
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

    const { channel, mode, label = "", replaceUserText = false } = body.data;
    const instruction = (body.data.instruction ?? "").trim();
    if (mode !== "fresh" && !instruction) {
      return c.json({ error: "Tell me what you'd like to change." }, 400);
    }

    const existing = readDraftByChannel(db, prospect.id, channel);
    const current = body.data.current ?? (existing ? { subject: existing.subject, body: existing.body } : undefined);
    // Keep user-typed lines unless the user explicitly opted to replace them.
    const keepLines =
      mode === "rewrite" && !replaceUserText && existing && current
        ? existing.protectedLines.filter((line) => current.body.includes(line))
        : [];

    const brief = buildBrief(prospect, angle, channel, active.traits);
    return streamEvents((signal) =>
      runDraftStream(prospect.id, angle.id, brief, signal, {
        mode,
        instruction,
        label,
        current,
        keepLines,
      }),
    );
  });

  // Saves a stopped mid-stream draft so the text so far is kept and added to history.
  routes.post("/prospects/:id/drafts/partial", async (c) => {
    const body = PartialSave.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "That's too long to save." }, 400);
    const prospect = readProspect(db, Id.parse(c.req.param("id")));
    if (!prospect) return c.json({ error: GONE }, 404);
    const angle = prospect.angles.find(({ chosen }) => chosen);
    const { channel, subject, body: draftBody, instruction = "Stopped early" } = body.data;
    if (!draftBody.trim() && !subject.trim()) return c.json({ error: "Nothing to keep yet." }, 400);

    const saved = saveDraftText(
      db,
      prospect.id,
      angle?.id ?? null,
      channel,
      { subject: channel === "email" ? subject : "", body: draftBody },
      { author: "ai", instruction, protectedLines: [], edited: false },
    );
    return saved ? c.json(saved) : c.json({ error: GONE }, 404);
  });

  // Rewrites only the selected character range in a draft's body, keeping all other text identical.
  routes.post("/drafts/:id/rewrite-selection", async (c) => {
    const body = SelectionRewrite.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Select some text and say how to change it." }, 400);
    if (!privacyAccepted(db)) return c.json({ error: "Read and accept the privacy notice first." }, 400);
    const draft = readDraft(db, Id.parse(c.req.param("id")));
    if (!draft) return c.json({ error: DRAFT_GONE }, 404);
    const prospect = readProspect(db, draft.prospectId);
    if (!prospect) return c.json({ error: GONE }, 404);
    const angle =
      prospect.angles.find(({ id }) => id === draft.angleId) ??
      prospect.angles.find(({ chosen }) => chosen) ?? {
        id: null,
        origin: "user" as const,
        point: "",
        why: "",
        quote: "",
        chosen: false,
      };
    const { active } = readState(db);
    if (!active) return c.json({ error: "Approve your voice profile first, under Voice." }, 400);
    if (activity.drafting) return c.json({ error: "I'm still writing the last one. Give me a moment." }, 409);

    const { start, end, instruction, label = "", subject, body: draftBody } = body.data;
    if (start >= end || end > draftBody.length || !draftBody.slice(start, end).trim()) {
      return c.json({ error: "Select some text in the message first." }, 400);
    }

    const brief = buildBrief(
      prospect,
      { id: angle.id ?? 0, origin: angle.origin, point: angle.point, why: angle.why, quote: angle.quote, chosen: angle.chosen },
      draft.channel,
      active.traits,
    );
    return streamEvents((signal) =>
      runSelectionStream(prospect.id, angle.id, brief, signal, {
        subject: draft.channel === "email" ? subject : "",
        body: draftBody,
        start,
        end,
        instruction,
        label,
        existingProtected: draft.protectedLines,
      }),
    );
  });

  routes.put("/drafts/:id", async (c) => {
    const body = Edit.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "That's too long to save." }, 400);
    return editDraft(db, Id.parse(c.req.param("id")), { subject: body.data.subject, body: body.data.body }, body.data.activeSeconds)
      ? c.body(null, 204)
      : c.json({ error: DRAFT_GONE }, 404);
  });

  routes.post("/drafts/:id/time", async (c) => {
    const body = ActiveTime.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Invalid active time." }, 400);
    return recordActiveSeconds(db, Id.parse(c.req.param("id")), body.data.activeSeconds)
      ? c.body(null, 204)
      : c.json({ error: DRAFT_GONE }, 404);
  });

  routes.post("/drafts/:id/versions/:versionId/restore", (c) => {
    const restored = restoreDraftVersion(db, Id.parse(c.req.param("id")), Id.parse(c.req.param("versionId")));
    return restored ? c.json(restored) : c.json({ error: "That version is no longer saved." }, 404);
  });

  routes.put("/note-limit", async (c) => {
    const body = NoteLimit.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: `Choose between ${MIN_NOTE_LIMIT} and ${MAX_NOTE_LIMIT} characters.` }, 400);
    saveNoteLimit(db, body.data.limit);
    return c.body(null, 204);
  });

  return routes;
}
