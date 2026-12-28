import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { z } from "zod";
import type { AiClient } from "../ai/client.ts";
import { searchWeb } from "../ai/searchWeb.ts";
import type { Activity } from "../nextStep.ts";
import { readProspect } from "../prospects.ts";
import { type Approval, approveFinding, finishRun, readResearch, rejectFinding, saveFindings, startRun, stopRun, verifyFindings } from "../research.ts";
import { MAX_SEARCHES, type ResearchReply, SEARCHES_PER_RUN } from "../researchTypes.ts";
import { privacyAccepted } from "./samples.ts";

const Id = z.coerce.number().int().positive().catch(0);
const Approve = z.object({ samePerson: z.boolean().default(false) });
const MISSING = "That person is no longer saved.";
const PROBLEMS: Record<Exclude<Approval, "ok">, [string, 400 | 404 | 409]> = {
  missing: ["That was already dealt with.", 404],
  unconfirmed: ["Confirm that this is the same person first.", 409],
  too_long: ["There's no room for more text about this person. Shorten it under Look again.", 400],
};

export function researchRoutes(db: DatabaseSync, claude: AiClient, activity: Activity) {
  const routes = new Hono();

  // One person, only when the user asks. Answers with a ResearchReply or an AiError.
  routes.post("/prospects/:id/research", async (c) => {
    const id = Id.parse(c.req.param("id"));
    if (!privacyAccepted(db)) return c.json({ error: "Read and accept the privacy notice first." }, 400);
    const person = readProspect(db, id);
    if (!person) return c.json({ error: MISSING }, 404);
    if (person.doNotContact) return c.json({ error: "You marked this person as Do not contact." }, 409);
    if (!person.name || !(person.company || person.role)) {
      return c.json({ error: "Add their name and company first, so I can tell them apart from others." }, 400);
    }
    const { left } = readResearch(db, id);
    if (left === 0) return c.json({ error: `You've used all ${MAX_SEARCHES} searches for this person.` }, 409);
    if (activity.finding) return c.json({ error: "I'm still looking at the last person. Give me a moment." }, 409);
    activity.finding = true;
    activity.onChange();
    try {
      const allowed = Math.min(left, SEARCHES_PER_RUN);
      const run = startRun(db, id, allowed);
      const { spent, result } = await searchWeb(claude, person, allowed, c.req.raw.signal);
      if (!readProspect(db, id)) return c.json({ error: MISSING }, 404); // Deleted in the meantime.
      if (!result) {
        stopRun(db, run, spent);
        return c.json({ error: "Cancelled." }, 409);
      }
      finishRun(db, run, spent);
      if ("type" in result) return c.json(result);
      const checked = verifyFindings(result, person);
      const reply: ResearchReply = {
        type: "done",
        added: saveFindings(db, id, checked),
        unproven: result.findings.length - checked.length,
      };
      return c.json(reply);
    } finally {
      activity.finding = false;
    }
  });

  routes.post("/findings/:id/approve", async (c) => {
    const body = Approve.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "Something was missing. Try again." }, 400);
    const result = approveFinding(db, Id.parse(c.req.param("id")), body.data.samePerson);
    if (result === "ok") return c.body(null, 204);
    const [error, status] = PROBLEMS[result];
    return c.json({ error }, status);
  });

  routes.post("/findings/:id/reject", (c) =>
    rejectFinding(db, Id.parse(c.req.param("id"))) ? c.body(null, 204) : c.json({ error: PROBLEMS.missing[0] }, 404),
  );

  return routes;
}
