import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { z } from "zod";
import { type AiClients, saveAgentSelection } from "../ai/client.ts";
import { isValidSelection, PROVIDERS } from "../ai/models.ts";

const SelectAgent = z.object({
  provider: z.enum(PROVIDERS),
  model: z.string().trim().min(1).max(100),
});

export function agentRoutes(db: DatabaseSync, ai: AiClients) {
  const routes = new Hono();

  routes.get("/agent", (c) => c.json(ai.status()));

  routes.put("/agent", async (c) => {
    const body = SelectAgent.safeParse(await c.req.json().catch(() => null));
    if (!body.success || !isValidSelection(body.data.provider, body.data.model)) {
      return c.json({ error: "Choose one of the listed providers and models." }, 400);
    }
    ai.selection = { provider: body.data.provider, model: body.data.model };
    saveAgentSelection(db, ai.selection);
    return c.json(ai.status());
  });

  return routes;
}
