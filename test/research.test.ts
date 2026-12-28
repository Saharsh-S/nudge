// Tests for Spec 19. Uses a pretend Claude and pretend pages, so nothing here costs money or touches the web.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/db.ts";
import type { Prospect } from "../server/prospectTypes.ts";
import { linkToQuote } from "../server/researchTypes.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-s19-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  for (const level of ["log", "error"] as const) mock.method(console, level, () => {});
});
afterEach(() => mock.restoreAll());

const URL_1 = "https://conf.example/talks/ana";
const QUOTE = "She closed twelve streets to cars outside schools in one summer";
const IDENTITY = "Ana Ruíz, planner at City of Porto";
const TEXT = `Slow is safe. 3 May 2025. ${IDENTITY}, gave this talk. ${QUOTE}, and kept them closed.`;
const finding = (more: object = {}) => ({
  url: URL_1, kind: "talk", quote: QUOTE, date: "3 May 2025", identityQuote: IDENTITY, samePerson: "yes", ...more,
});
const fetched = (url = URL_1, data = TEXT, title: string | null = "Slow is safe") => ({
  type: "web_fetch_tool_result", tool_use_id: "f1",
  content: {
    type: "web_fetch_result", url, retrieved_at: null,
    content: { type: "document", title, citations: null, source: { type: "text", media_type: "text/plain", data } },
  },
});
const found = (...findings: object[]) => ({ type: "text", text: JSON.stringify({ findings }), citations: null });
const usage = (searches = 1) => ({
  input_tokens: 10_000, output_tokens: 1000, server_tool_use: { web_search_requests: searches, web_fetch_requests: 1 },
});
type Reply = { content: object[]; stop?: string; usage?: object };

let count = 0;
async function setup({ person = {} }: { person?: object } = {}) {
  const db = openDatabase(path.join(dir, String(++count), "test.db"));
  const state = { sent: [] as any[], replies: [] as Reply[], before: async () => {} };
  const claude = new Anthropic({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (_url, init) => {
      state.sent.push(JSON.parse(String(init!.body)));
      await state.before();
      init!.signal?.throwIfAborted();
      const reply = state.replies.shift();
      if (!reply) return Response.json({ type: "error", error: { type: "overloaded_error", message: "busy" } }, { status: 529 });
      return Response.json({
        id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", stop_sequence: null,
        content: reply.content, stop_reason: reply.stop ?? "end_turn", usage: reply.usage ?? usage(),
      });
    },
  });
  const app = createApp(db, claude);
  const call = (method: string, url: string, body?: unknown, signal?: AbortSignal) =>
    app.request(`/api${url}`, {
      method, headers: { host: "127.0.0.1:4317" }, ...(signal && { signal }), ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  await call("POST", "/privacy");
  const { name, role, company } = { name: "Ana Ruiz", role: "Planner", company: "City of Porto", ...person };
  const id = Number(
    db.prepare("INSERT INTO prospects (name, role, company, source_text) VALUES (?, ?, ?, 'PASTED TEXT')").run(name, role, company).lastInsertRowid,
  );
  const look = async (...content: object[]) => {
    if (content.length) state.replies.push({ content });
    const response = await call("POST", `/prospects/${id}/research`);
    return { status: response.status, body: (await response.json()) as any };
  };
  const read = async () => (await (await call("GET", `/prospects/${id}`)).json()) as Prospect;
  return { db, id, state, call, look, read };
}

test("the search is limited, never uses LinkedIn, and sends only who they are", async () => {
  const { db, state, look, read } = await setup();
  assert.deepEqual((await look(fetched(), found(finding()))).body, { type: "done", added: 1, unproven: 0 });
  const [{ tools, messages }] = state.sent;
  assert.deepEqual(tools.map((tool: any) => [tool.type, tool.max_uses]), [["web_search_20260318", 3], ["web_fetch_20260318", 5]]);
  for (const tool of tools) {
    assert.ok(tool.blocked_domains.includes("linkedin.com"));
    assert.deepEqual(tool.allowed_callers, ["direct"]); // Or the pages wouldn't come back to be checked.
  }
  assert.deepEqual(JSON.parse(messages[0].content), { name: "Ana Ruiz", role: "Planner", company: "City of Porto" });
  assert.doesNotMatch(JSON.stringify(state.sent), /PASTED TEXT/);
  const { findings, research } = await read();
  assert.deepEqual(findings, [{
    id: 1, kind: "talk", url: URL_1, title: "Slow is safe", date: "3 May 2025", quote: QUOTE, identityQuote: IDENTITY, sure: true, status: "waiting",
  }]);
  // One search, 10,000 tokens in and 1,000 out: $0.01 + $0.04 + $0.02.
  assert.deepEqual([research.left, research.dollars.toFixed(4), research.stopped], [8, "0.0700", false]);
  db.close();
});

test("only quotes on a page that was really opened are kept", async () => {
  const { db, look, read } = await setup();
  const linkedin = "https://pt.linkedin.com/in/ana";
  const { body } = await look(
    { type: "web_search_tool_result", tool_use_id: "s1", content: [{ type: "web_search_result", url: "https://seen.example/", title: "x", encrypted_content: "x", page_age: "May 2025" }] },
    { type: "web_fetch_tool_result", tool_use_id: "f0", content: { type: "web_fetch_tool_result_error", error_code: "url_not_accessible" } },
    fetched(), fetched(linkedin), fetched("http://plain.example/"),
    fetched("https://other.example/", `Someone Else, City of Porto. ${QUOTE}.`),
    found(
      finding({ quote: "She won a national award for her work on streets" }),
      finding({ quote: "Slow is safe" }), // Too short to mean anything.
      finding({ url: "https://seen.example/" }), // In the results, but never opened.
      finding({ url: linkedin }),
      finding({ url: "http://plain.example/" }), // The app only opens https links.
      finding({ url: "https://other.example/" }), // Doesn't name them.
      finding({ url: "javascript:alert(1)" }),
    ),
  );
  assert.deepEqual(body, { type: "done", added: 0, unproven: 7 });
  assert.deepEqual((await read()).findings, []);
  db.close();
});

test("a date has to come from the page or the search", async () => {
  const { db, look, read } = await setup();
  const other = "https://news.example/a";
  await look(
    { type: "web_search_tool_result", tool_use_id: "s1", content: [{ type: "web_search_result", url: other, title: "x", encrypted_content: "x", page_age: "June 1, 2025" }] },
    fetched(), fetched(other),
    found(finding({ date: "4 May 2025" }), finding({ url: `${other}#top`, date: "" })),
  );
  assert.deepEqual((await read()).findings.map(({ date, url }) => [date, url]), [["", URL_1], ["June 1, 2025", other]]);
  db.close();
});

test("a namesake is never a sure match", async () => {
  const cases: [string, object, string, object?][] = [
    ["another company", {}, "Ana Ruiz, planner at City of Leeds"],
    ["only the role fits", {}, "Ana Ruiz is a Planner"],
    ["the company is only elsewhere on the page", {}, "Ana Ruiz gave this talk"],
    ["part of a word", { company: "Meta" }, "Ana Ruiz works on metadata"],
    ["the company is only in their name", { name: "Ana Porto", company: "Porto" }, "Ana Porto, planner in Leeds"],
    ["no company saved", { company: "" }, "Ana Ruiz, Planner at City of Porto"],
    ["a company that says nothing", { company: "Self-employed" }, "Ana Ruiz, self-employed planner"],
    ["only a first name", { name: "Ana" }, "Ana, planner at City of Porto"],
    ["Claude isn't sure", {}, "Ana Ruiz, planner at City of Porto", { samePerson: "unsure" }],
    ["made-up proof", {}, "", { identityQuote: "Ana Ruiz of City of Porto" }],
  ];
  for (const [label, person, identity, more] of cases) {
    const { db, look, read } = await setup({ person });
    const name = (person as { name?: string }).name ?? "Ana Ruiz";
    const page = `${identity || name}. City of Porto sponsored the event. ${QUOTE}.`;
    await look(fetched(URL_1, page), found(finding({ identityQuote: identity, date: "", ...more })));
    assert.deepEqual((await read()).findings.map(({ sure }) => sure), [false], label);
    db.close();
  }
  // Titles after a name and endings like "Ltd" don't get in the way.
  const { db, look, read } = await setup({ person: { name: "Ana Ruiz, PhD", company: "North Ltd." } });
  await look(fetched(URL_1, `Ana Ruiz (North). ${QUOTE}.`), found(finding({ identityQuote: "Ana Ruiz (North)" })));
  assert.equal((await read()).findings[0]!.sure, true);
  db.close();
});

test("nothing is used until it's approved, and an unsure match has to be confirmed", async () => {
  const { db, state, id, call, look, read } = await setup();
  const second = "He also wrote the handbook that other cities now follow";
  await look(fetched(URL_1, `${TEXT} ${second}.`), found(finding(), finding({ quote: second, samePerson: "unsure" })));
  assert.equal((await read()).sourceText, "PASTED TEXT");
  const [sure, unsure] = (await read()).findings;
  assert.equal((await call("POST", `/findings/${unsure!.id}/approve`, {})).status, 409);
  assert.equal((await read()).sourceText, "PASTED TEXT");
  assert.equal((await call("POST", `/findings/${sure!.id}/approve`, {})).status, 204);
  const expected = `PASTED TEXT\n\nAbout Ana Ruiz, from Slow is safe, 3 May 2025, ${URL_1}:\n${QUOTE}`;
  assert.equal((await read()).sourceText, expected);
  assert.equal((await call("POST", `/findings/${sure!.id}/approve`, {})).status, 404); // Not added twice.
  assert.equal((await call("POST", `/findings/${unsure!.id}/reject`)).status, 204);
  assert.equal((await call("POST", `/findings/${unsure!.id}/approve`, { samePerson: true })).status, 404);
  assert.equal((await read()).sourceText, expected);

  // Approved text can back a reason. Rejected findings don't come back.
  state.replies.push({ content: [found()].map(() => ({ type: "text", text: JSON.stringify({
    person: { name: "Ana Ruiz", role: "", company: "" },
    angles: [QUOTE, second].map((quote) => ({ point: "Ask about it", quote, why: "", aboutMeQuote: "" })),
  }) })) });
  await call("POST", "/prospects/find", { id, text: expected });
  assert.deepEqual((await read()).angles.map(({ quote }) => quote), [QUOTE]);
  assert.deepEqual((await look(fetched(URL_1, `${TEXT} ${second}.`), found(finding({ quote: second })))).body, { type: "done", added: 0, unproven: 0 });

  // Deleting them deletes all of it.
  await call("DELETE", `/prospects/${id}`);
  for (const table of ["findings", "research_runs"]) assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n, 0);
  db.close();
});

test("finding nothing is a plain answer", async () => {
  const { db, look } = await setup();
  assert.deepEqual((await look(found())).body, { type: "done", added: 0, unproven: 0 });
  db.close();
});

test("a paused search carries on with every page kept, and all of it is counted", async () => {
  const { db, state, look, read } = await setup();
  const first = [{ type: "text", text: "Looking.", citations: null }, fetched()];
  state.replies.push({ content: first, stop: "pause_turn", usage: usage(2) }, { content: [found(finding())], usage: usage(1) });
  assert.equal((await look()).body.added, 1);
  assert.deepEqual(state.sent[1].messages.slice(1), [{ role: "assistant", content: first }]);
  assert.deepEqual([(await read()).research.left, (await read()).research.dollars.toFixed(2)], [6, "0.15"]);
  db.close();
});

test("one person can't use more than nine searches", async () => {
  const { db, state, look, read } = await setup();
  for (const searches of [3, 3, 2, 1]) {
    state.replies.push({ content: [found()], usage: usage(searches) });
    assert.equal((await look()).status, 200);
  }
  assert.deepEqual(state.sent.map(({ tools }) => tools[0].max_uses), [3, 3, 3, 1]);
  assert.equal((await read()).research.left, 0);
  assert.equal((await look()).status, 409);
  assert.equal(state.sent.length, 4);
  db.close();
});

test("stopping counts the searches, and a failure costs none", async () => {
  const { db, id, state, call, look, read } = await setup();
  assert.equal((await look()).body.code, "busy");
  assert.deepEqual((await read()).research, { left: 9, dollars: 0, stopped: false });
  state.replies.push({ content: [found()], stop: "refusal" });
  assert.equal((await look()).body.code, "refused");
  assert.equal((await read()).research.left, 8); // It ran, so it counts.
  const controller = new AbortController();
  state.before = async () => {
    // Already counted while it runs, so the page is right the moment it's stopped.
    assert.deepEqual((await read()).research.left, 5);
    controller.abort();
  };
  await call("POST", `/prospects/${id}/research`, undefined, controller.signal);
  const { left, stopped } = (await read()).research;
  assert.deepEqual([left, stopped], [5, true]);
  db.close();
});

test("it won't search for someone it can't tell apart, or who shouldn't be contacted", async () => {
  for (const person of [{ name: "" }, { role: "", company: "" }]) {
    const { db, look, state } = await setup({ person });
    assert.equal((await look()).status, 400);
    assert.equal(state.sent.length, 0);
    db.close();
  }
  const { db, look, state } = await setup();
  db.exec("UPDATE prospects SET do_not_contact = 1");
  assert.equal((await look()).status, 409);
  assert.equal(state.sent.length, 0);
  db.close();
});

test("links open at the quote", () => {
  assert.equal(linkToQuote({ url: URL_1, quote: "A well-made, short one" }), `${URL_1}#:~:text=A%20well%2Dmade%2C%20short%20one`);
  assert.equal(linkToQuote({ url: URL_1, quote: QUOTE }), `${URL_1}#:~:text=She%20closed%20twelve%20streets,schools%20in%20one%20summer`);
});
