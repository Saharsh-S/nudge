import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { z } from "zod";
import type { AiClient } from "../ai/client.ts";
import { findAngles } from "../ai/findAngles.ts";
import type { Activity } from "../nextStep.ts";
import {
  addOwnAngle,
  chooseAngle,
  readProspect,
  recentProspects,
  saveFound,
  verifyFound,
} from "../prospects.ts";
import { MAX_POINT_LENGTH, MAX_SOURCE_LENGTH } from "../prospectTypes.ts";
import { privacyAccepted, readAboutMe } from "./samples.ts";

const FindRequest = z.object({
  id: z.number().int().positive().optional(),
  text: z.string().trim().min(1).max(MAX_SOURCE_LENGTH),
});
const Field = z.string().trim().max(200);
const OptionalEmail = z.union([z.literal(""), z.email().max(320)]);
const Details = z.object({
  name: Field,
  role: Field,
  company: Field,
  email: OptionalEmail.optional(),
  sourceUrl: z.union([z.literal(""), z.url({ protocol: /^https?$/ }).max(2000)]),
});
const EmailUpdate = z.object({ email: OptionalEmail });
const OwnAngle = z.object({ point: z.string().trim().min(1).max(MAX_POINT_LENGTH) });
const Id = z.coerce.number().int().positive().catch(0);
const MISSING = "That person is no longer saved.";

export function prospectRoutes(db: DatabaseSync, claude: AiClient, activity: Activity) {
  const routes = new Hono();

  routes.get("/", (c) => c.json(recentProspects(db)));

  // Answers with { type: "done", id } or an AiError.
  routes.post("/find", async (c) => {
    const body = FindRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return c.json({ error: "Paste some text about one person, up to 50,000 characters." }, 400);
    }
    const { id, text } = body.data;
    if (!privacyAccepted(db)) return c.json({ error: "Read and accept the privacy notice first." }, 400);
    if (id !== undefined && !readProspect(db, id)) return c.json({ error: MISSING }, 404);
    if (activity.finding) return c.json({ error: "I'm still looking at the last person. Give me a moment." }, 409);
    activity.finding = true;
    activity.onChange();
    try {
      const aboutMe = readAboutMe(db);
      const reply = await findAngles(claude, text, aboutMe, c.req.raw.signal);
      if (!reply) return c.json({ error: "Cancelled." }, 409);
      if ("type" in reply) return c.json(reply);
      const saved = saveFound(db, verifyFound(reply.found, text, aboutMe), text, id);
      return saved === null ? c.json({ error: MISSING }, 404) : c.json({ type: "done", id: saved });
    } finally {
      activity.finding = false;
    }
  });

  routes.get("/:id", (c) => {
    const prospect = readProspect(db, Id.parse(c.req.param("id")));
    return prospect ? c.json(prospect) : c.json({ error: MISSING }, 404);
  });

  routes.put("/:id", async (c) => {
    const body = Details.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return c.json({ error: "Check the details. An email should look like name@company.com and links should start with https://." }, 400);
    }
    const { name, role, company, email, sourceUrl } = body.data;
    const id = Id.parse(c.req.param("id"));
    const { changes } =
      email === undefined
        ? db
            .prepare("UPDATE prospects SET name = ?, role = ?, company = ?, source_url = ? WHERE id = ?")
            .run(name, role, company, sourceUrl, id)
        : db
            .prepare("UPDATE prospects SET name = ?, role = ?, company = ?, email = ?, source_url = ? WHERE id = ?")
            .run(name, role, company, email, sourceUrl, id);
    return changes ? c.body(null, 204) : c.json({ error: MISSING }, 404);
  });

  routes.put("/:id/email", async (c) => {
    const body = EmailUpdate.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Enter a valid email address, or leave it blank." }, 400);
    const { changes } = db
      .prepare("UPDATE prospects SET email = ? WHERE id = ?")
      .run(body.data.email, Id.parse(c.req.param("id")));
    return changes ? c.body(null, 204) : c.json({ error: MISSING }, 404);
  });

  routes.post("/:id/angles", async (c) => {
    const body = OwnAngle.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: `Write a reason, up to ${MAX_POINT_LENGTH} characters.` }, 400);
    return addOwnAngle(db, Id.parse(c.req.param("id")), body.data.point)
      ? c.body(null, 204)
      : c.json({ error: MISSING }, 404);
  });

  routes.post("/:id/angles/:angleId/choose", (c) =>
    chooseAngle(db, Id.parse(c.req.param("id")), Id.parse(c.req.param("angleId")))
      ? c.body(null, 204)
      : c.json({ error: MISSING }, 404),
  );

  routes.delete("/:id", (c) => {
    db.prepare("DELETE FROM prospects WHERE id = ?").run(Id.parse(c.req.param("id")));
    // Also clears their text from SQLite's write-ahead file.
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return c.body(null, 204);
  });

  return routes;
}
