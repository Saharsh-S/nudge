import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { z } from "zod";
import { checkFacts } from "../ai/checkFacts.ts";
import type { AiClient } from "../ai/client.ts";
import { INVALID } from "../ai/errors.ts";
import { verifyFactCheck } from "../draftChecks.ts";
import type { AiError } from "../ai/events.ts";
import { streamEvents } from "../ai/respond.ts";
import { type Brief, type Revision, writeDraft } from "../ai/writeDraft.ts";
import { CHANNELS } from "../channels.ts";
import {
  addActiveSeconds,
  baseOf,
  discardDraft,
  dismissHandoff,
  editDraft,
  pickSamples,
  readDraft,
  readLinkedinNoteUsage,
  readNoteLimit,
  recentBodies,
  recordHandoff,
  restoreVersion,
  saveLinkedinMonthlyLimit,
  saveNoteLimit,
  saveWritten,
  type Written,
} from "../drafts.ts";
import {
  currentDraft,
  DRAFT_KINDS,
  type DraftEvent,
  type DraftKind,
  type DraftText,
  FINISH,
  MAX_BODY_LENGTH,
  MAX_INSTRUCTION_LENGTH,
  MAX_NOTE_LIMIT,
  MAX_SUBJECT_LENGTH,
  MIN_NOTE_LIMIT,
  QUICK,
  splitDraft,
} from "../draftTypes.ts";
import { readNotes, readOutreach, whyNot } from "../followUps.ts";
import { MAX_LINKEDIN_MONTHLY_LIMIT, MIN_LINKEDIN_MONTHLY_LIMIT } from "../handoff.ts";
import type { Note } from "../followUpTypes.ts";
import type { Activity } from "../nextStep.ts";
import { hideOwnWords, ownSpans, ownSubject, partsAt, restoreOwnWords, type Span } from "../ownWords.ts";
import { readSamples, readState } from "../profile.ts";
import { readProspect } from "../prospects.ts";
import type { Prospect } from "../prospectTypes.ts";
import { rulesFor } from "../rules.ts";
import { isDraftDoNotContact } from "../tracker.ts";
import { privacyAccepted, readAboutMe } from "./samples.ts";

const WriteRequest = z.object({
  channel: z.enum(CHANNELS),
  kind: z.enum(DRAFT_KINDS).default("first"),
  instruction: z.string().trim().max(MAX_INSTRUCTION_LENGTH).default(""),
  /** Whether the user's own words must survive. */
  keep: z.boolean().default(true),
  selection: z
    .object({ start: z.number().int().min(0), end: z.number().int(), text: z.string().trim().min(1) })
    .optional(),
});
// Not trimmed, because this saves while the user is still typing.
const Edit = z.object({ subject: z.string().max(MAX_SUBJECT_LENGTH), body: z.string().max(MAX_BODY_LENGTH) });
const Restore = z.object({ versionId: z.number().int().positive() });
const Time = z.object({ seconds: z.number().int().min(1).max(3600) });
const NoteLimit = z.object({ limit: z.number().int().min(MIN_NOTE_LIMIT).max(MAX_NOTE_LIMIT) });
const HandoffBody = z.object({ via: z.enum(["gmail", "linkedin"]) });
const LinkedinMonthlyLimit = z.object({
  limit: z.number().int().min(MIN_LINKEDIN_MONTHLY_LIMIT).max(MAX_LINKEDIN_MONTHLY_LIMIT),
});
const Id = z.coerce.number().int().positive().catch(0);
const GONE = "That person is no longer saved.";
const NO_DRAFT = "That draft is no longer saved.";
const LOST_WORDS: AiError = {
  type: "error",
  code: "invalid",
  message: "That version left out some of your own words, so I didn't use it. Retry usually fixes it.",
};

const chatText = (notes: Note[]) =>
  notes.filter((note) => note.kind === "chat").map((note) => note.text).reverse().join("\n\n");

/** What a message's claims are checked against, which depends on what it was allowed to use. */
function factSources(prospect: Prospect, kind: DraftKind, notes: Note[]) {
  if (kind === "thank_you") {
    // The chat notes are the user's own words, so they count for both people.
    return { person: { name: prospect.name, role: "", company: "" }, sourceText: "", userReasons: [chatText(notes)] };
  }
  const reply = kind === "reply" ? notes.filter((note) => note.kind === "reply").map((note) => note.text) : [];
  return {
    person: prospect,
    sourceText: [prospect.sourceText, ...reply].join("\n\n"),
    userReasons: prospect.angles.filter((angle) => angle.origin === "user").map((angle) => angle.point),
  };
}

/** Turns Claude's reply into a message, or into what's wrong with it. */
type Finish = (reply: string, stopped: boolean) => Omit<Written, "instruction" | "stopped"> | AiError | null;
type Plan = { show: (reply: string) => DraftText; finish: Finish };

/** For a new message or a rewrite of all of it. A set `subject` replaces Claude's, and `subjectOwn` says if the user typed it. */
function planWhole(channel: Brief["channel"], keep: string[], subject: string | null, subjectOwn = false): Plan {
  const read = (reply: string) => {
    const text = splitDraft(channel, reply);
    return { ...restoreOwnWords(text.body, keep), subject: subject ?? text.subject };
  };
  return {
    show: (reply) => {
      const { subject, body } = read(reply);
      return { subject, body };
    },
    finish: (reply, stopped) => {
      const { subject: line, body, spans, missing } = read(reply);
      if (!body.trim()) return stopped ? null : INVALID;
      if (missing.length > 0 && !stopped) return LOST_WORDS;
      // Stopped before Claude reached them, so they go at the end.
      const full = [body.trimEnd(), ...missing].join("\n\n");
      const rest = { start: body.trimEnd().length, end: full.length };
      const parts = partsAt(full, missing.length > 0 ? [...spans, rest] : spans);
      return { subject: line, body: full, kept: { subject: subjectOwn, parts } };
    },
  };
}

/** For a rewrite of one part. Everything outside the selection comes straight from the draft. */
function planSelection(draft: DraftText, own: Span[], subjectOwn: boolean, start: number, end: number): Plan {
  const before = draft.body.slice(0, start);
  const after = draft.body.slice(end);
  const show = (reply: string) => ({ subject: draft.subject, body: before + reply.trim() + after });
  return {
    show,
    finish: (reply, stopped) => {
      if (stopped) return null; // Half a sentence is no use, so the original stays.
      if (!reply.trim()) return INVALID;
      const { subject, body } = show(reply);
      const shift = body.length - draft.body.length;
      // What the user typed outside the selection is still theirs.
      const theirs = own.flatMap((span) => [
        { start: span.start, end: Math.min(span.end, start) },
        { start: Math.max(span.start, end) + shift, end: span.end + shift },
      ]);
      return { subject, body, kept: { subject: subjectOwn, parts: partsAt(body, theirs.filter((s) => s.start < s.end)) } };
    },
  };
}

export function draftRoutes(db: DatabaseSync, claude: AiClient, activity: Activity) {
  const routes = new Hono();
  /** Stops the writing but keeps the text so far, unlike disconnecting. */
  let stopping: AbortController | null = null;

  type Job = { prospectId: number; angleId: number | null; brief: Brief; plan: Plan; instruction: string; unfinished: boolean };
  async function* write(job: Job, disconnected: AbortSignal): AsyncGenerator<DraftEvent> {
    const { prospectId, angleId, brief, plan, instruction, unfinished } = job;
    const stop = new AbortController();
    stopping = stop;
    activity.drafting = { name: brief.person.name };
    activity.onChange();
    try {
      let reply = "";
      let finished = false;
      for await (const event of writeDraft(claude, brief, AbortSignal.any([stop.signal, disconnected]))) {
        if (event.type === "error") {
          yield event;
          return;
        }
        if (event.type === "done") finished = true;
        else {
          reply += event.text;
          yield { type: "draft", ...plan.show(reply) };
        }
      }
      // Only a finished or deliberately stopped message is saved, so a failure leaves the last one alone.
      if (!finished && !stop.signal.aborted) return;
      const result = plan.finish(reply, !finished);
      const stopped = !finished || unfinished;
      if (result && "type" in result) yield result;
      else if (result && !saveWritten(db, prospectId, angleId, brief.channel, { ...result, instruction, stopped }, brief.kind)) {
        yield { type: "error", code: "unknown", message: GONE };
      } else yield { type: "done" };
    } finally {
      stopping = null;
      activity.drafting = null;
      activity.onChange();
    }
  }

  // Writes or changes the message for one channel. Answers with a stream of DraftEvents.
  routes.post("/prospects/:id/drafts", async (c) => {
    const body = WriteRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "I couldn't read that request. Keep it under 1,000 characters." }, 400);
    if (!privacyAccepted(db)) return c.json({ error: "Read and accept the privacy notice first." }, 400);
    const prospect = readProspect(db, Id.parse(c.req.param("id")));
    if (!prospect) return c.json({ error: GONE }, 404);
    if (prospect.doNotContact) {
      return c.json({ error: "This person is marked Do not contact. Turn it off on their Tracker page to write a draft." }, 403);
    }
    const { active } = readState(db);
    if (!active) return c.json({ error: "Approve your voice profile first, under Voice." }, 400);
    if (activity.drafting) return c.json({ error: "I'm still writing the last one. Give me a moment." }, 409);

    const { channel, kind, instruction, keep, selection } = body.data;
    if (kind !== "first" && channel === "linkedin_note") {
      return c.json({ error: "A connection note only works once. Use email or a LinkedIn message." }, 400);
    }
    const problem = whyNot(db, prospect.id, kind);
    if (problem) return c.json({ error: problem }, 409);
    const draft = currentDraft(prospect.drafts, channel, kind);
    const chosen = prospect.angles.find((angle) => angle.chosen);
    // A change keeps the reason the message was written for. Writing afresh uses the one picked now.
    const original = instruction && prospect.angles.find(({ id }) => id === draft?.angleId);
    // Later messages go back to the reason the first one was written for.
    const firstAngle = prospect.drafts.find((one) => one.kind === "first" && one.sent && one.angleId !== null)?.angleId;
    const earlierReason = kind !== "first" && prospect.angles.find(({ id }) => id === firstAngle);
    const angle = kind === "thank_you" ? null : original || earlierReason || chosen || null;
    if (kind === "first" && !angle && !(draft && instruction)) return c.json({ error: "Pick a reason to reach out first." }, 400);
    if (selection && !(draft && instruction)) return c.json({ error: "Say how to change the selected part." }, 400);

    const outreach = kind === "first" ? [] : readOutreach(db, prospect.id);
    const notes = kind === "first" ? [] : readNotes(db, prospect.id);
    // An answer in the same email conversation keeps its subject.
    const thread = outreach.findLast((one) => one.subject.trim() !== "")?.subject.trim() ?? "";
    const subject =
      channel === "email" && (kind === "follow_up" || kind === "reply") && thread
        ? (/^re:/i.test(thread) ? thread : `Re: ${thread}`).slice(0, MAX_SUBJECT_LENGTH)
        : null;
    let plan = planWhole(channel, [], subject);
    let revise: Revision | null = null;
    /** Changing one part of a stopped message doesn't finish it. */
    let unfinished = false;
    // Something typed freely may need more facts. The quick buttons never do.
    const custom = instruction !== "" && instruction !== FINISH && !(instruction in QUICK);
    const wanted = instruction === FINISH ? "Finish the message." : (QUICK[instruction] ?? instruction);
    const source = custom && kind !== "thank_you" ? prospect.sourceText : "";
    if (draft) {
      const base = baseOf(draft);
      const own = ownSpans(draft.body, base);
      const subjectOwn = channel === "email" && draft.subject.trim() !== "" && ownSubject(draft.subject, base);
      if (selection) {
        const { start, end, text } = selection;
        // Spaces at the edges of a selection stay out of it.
        const from = start + (draft.body.slice(start).length - draft.body.slice(start).trimStart().length);
        if (end > draft.body.length || draft.body.slice(start, end).trim() !== text) {
          return c.json({ error: "The message has changed. Select that part again." }, 409);
        }
        const to = from + text.length;
        const selected = { before: draft.body.slice(0, from), text, after: draft.body.slice(to) };
        unfinished = base.stopped;
        plan = planSelection(draft, own, subjectOwn, from, to);
        revise = { draft, keep: [], instruction: wanted, unfinished: false, source, selected };
      } else {
        const hidden = keep ? hideOwnWords(draft.body, own) : { text: draft.body, parts: [] };
        if (keep && draft.body.trim() && !hidden.text.replace(/\[\[KEEP_\d+\]\]/g, "").trim()) {
          return c.json({ error: "This is all in your own words, so I left it alone. Untick “Keep what I typed” to let me change it." }, 422);
        }
        plan = planWhole(channel, hidden.parts, keep && subjectOwn ? draft.subject : subject, keep && subjectOwn);
        revise = {
          draft: { subject: draft.subject, body: hidden.text },
          keep: hidden.parts,
          instruction: wanted,
          unfinished: base.stopped,
          source,
          selected: null,
        };
      }
    } else if (instruction) {
      revise = { draft: { subject: "", body: "" }, keep: [], instruction: wanted, unfinished: true, source, selected: null };
    }

    const brief: Brief = {
      channel,
      kind,
      alreadySent: outreach,
      theirReply: notes.find((note) => note.kind === "reply")?.text ?? "",
      chat: chatText(notes),
      noteLimit: readNoteLimit(db),
      person: prospect,
      angle,
      aboutMe: readAboutMe(db),
      traits: active.traits,
      rules: rulesFor(db, channel),
      samples: pickSamples(readSamples(db), channel),
      earlier: recentBodies(db, prospect.id),
      revise,
    };
    const job: Job = { prospectId: prospect.id, angleId: angle?.id ?? null, brief, plan, instruction, unfinished };
    return streamEvents((signal) => write(job, signal));
  });

  // The stream then ends with `done`, once the text so far is saved.
  routes.post("/drafts/stop", (c) => {
    stopping?.abort();
    return c.body(null, 204);
  });

  routes.put("/drafts/:id", async (c) => {
    const body = Edit.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "That's too long to save." }, 400);
    return editDraft(db, Id.parse(c.req.param("id")), body.data)
      ? c.body(null, 204)
      : c.json({ error: NO_DRAFT }, 404);
  });

  routes.post("/drafts/:id/restore", async (c) => {
    const body = Restore.safeParse(await c.req.json().catch(() => null));
    const id = Id.parse(c.req.param("id"));
    if (!body.success || !restoreVersion(db, id, body.data.versionId)) return c.json({ error: NO_DRAFT }, 404);
    return c.json(readDraft(db, id));
  });

  routes.post("/drafts/:id/time", async (c) => {
    const body = Time.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "That isn't a length of time." }, 400);
    return addActiveSeconds(db, Id.parse(c.req.param("id")), body.data.seconds)
      ? c.body(null, 204)
      : c.json({ error: NO_DRAFT }, 404);
  });

  // Fact-checks a draft's claims against saved source text and About me. Never passes on failure.
  routes.post("/drafts/:id/check", async (c) => {
    const body = Edit.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "That's too long to check." }, 400);
    if (!privacyAccepted(db)) return c.json({ error: "Read and accept the privacy notice first." }, 400);
    const draft = readDraft(db, Id.parse(c.req.param("id")));
    if (!draft) return c.json({ error: NO_DRAFT }, 404);
    const prospect = readProspect(db, draft.prospectId);
    if (!prospect) return c.json({ error: GONE }, 404);
    if (!body.data.body.trim() && !body.data.subject.trim()) {
      return c.json({ type: "done", claims: [] });
    }

    const { person, sourceText, userReasons } = factSources(prospect, draft.kind, readNotes(db, prospect.id));
    const aboutMe = readAboutMe(db);
    const alreadySent = draft.kind === "first" ? [] : readOutreach(db, prospect.id).map((sent) => sent.body);
    const reply = await checkFacts(
      claude,
      { person, sourceText, userReasons, aboutMe, alreadySent, draft: body.data },
      c.req.raw.signal,
    );
    if (!reply) return c.body(null, 204);
    if ("type" in reply) return c.json(reply);

    const personText = [person.name, person.role, person.company, sourceText].filter(Boolean).join("\n");
    const verified = verifyFactCheck(reply.claims, body.data, {
      personText,
      aboutMe,
      userReasons: userReasons.join("\n"),
    });
    return c.json({ type: "done", ...verified });
  });

  routes.post("/drafts/:id/handoff", async (c) => {
    const body = HandoffBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Choose Gmail or LinkedIn." }, 400);
    const id = Id.parse(c.req.param("id"));
    if (isDraftDoNotContact(db, id)) {
      return c.json({ error: "This person is marked Do not contact. Turn it off on their Tracker page first." }, 403);
    }
    if (!recordHandoff(db, id, body.data.via)) return c.json({ error: NO_DRAFT }, 404);
    return c.json(readDraft(db, id));
  });

  routes.post("/drafts/:id/handoff/dismiss", (c) => {
    const id = Id.parse(c.req.param("id"));
    if (!dismissHandoff(db, id)) return c.json({ error: NO_DRAFT }, 404);
    return c.json(readDraft(db, id));
  });

  routes.delete("/drafts/:id", (c) => {
    return discardDraft(db, Id.parse(c.req.param("id"))) ? c.body(null, 204) : c.json({ error: NO_DRAFT }, 404);
  });

  routes.get("/linkedin-notes", (c) => c.json(readLinkedinNoteUsage(db)));

  routes.put("/linkedin-notes/limit", async (c) => {
    const body = LinkedinMonthlyLimit.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return c.json(
        { error: `Choose between ${MIN_LINKEDIN_MONTHLY_LIMIT} and ${MAX_LINKEDIN_MONTHLY_LIMIT} notes per month.` },
        400,
      );
    }
    saveLinkedinMonthlyLimit(db, body.data.limit);
    return c.json(readLinkedinNoteUsage(db));
  });

  routes.put("/note-limit", async (c) => {
    const body = NoteLimit.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: `Choose between ${MIN_NOTE_LIMIT} and ${MAX_NOTE_LIMIT} characters.` }, 400);
    saveNoteLimit(db, body.data.limit);
    return c.body(null, 204);
  });

  return routes;
}
