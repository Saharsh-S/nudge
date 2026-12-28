import type { DatabaseSync } from "node:sqlite";
import { type Context, Hono } from "hono";
import { readResults, repliesCsv, weeksCsv } from "../results.ts";

export function resultRoutes(db: DatabaseSync) {
  const routes = new Hono();
  const file = (c: Context, name: string, text: string) => {
    c.header("content-type", "text/csv; charset=utf-8");
    c.header("content-disposition", `attachment; filename="${name}"`);
    return c.body(text);
  };
  routes.get("/", (c) => c.json(readResults(db)));
  routes.get("/weeks.csv", (c) => file(c, "coffeechat-weeks.csv", weeksCsv(readResults(db))));
  routes.get("/replies.csv", (c) => file(c, "coffeechat-replies.csv", repliesCsv(readResults(db))));
  return routes;
}
