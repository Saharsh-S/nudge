// Opens the real blob and panel for a few seconds. Uses temporary data and a pretend clipboard, shortcut,
// Claude and secure storage, so it never touches yours. Run with: npm run test:desktop
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { app, BrowserWindow, clipboard, globalShortcut, safeStorage, screen, shell } from "electron";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coffeechat-desktop-"));
const profile = path.join(dir, "profile");
process.env.COFFEECHAT_DATA_DIR = path.join(dir, "data");
process.env.COFFEECHAT_PORT = "4398";
for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) process.env[name] = "";
process.env.ANTHROPIC_CONFIG_DIR = path.join(dir, "no-sign-in");
app.setPath("userData", profile);
let finished = false;
const timer = setTimeout(() => finish(new Error("Took longer than 50 seconds")), 50_000);
process.on("uncaughtException", (error) => finish(error));

const URL_BASE = "http://127.0.0.1:4398";
const GOOD_KEY = "sk-ant-good";

const ANA = "Ana Ruiz\nTransport Planner at City of Porto\nLed the redesign of twelve school streets";
let copied = ANA;
let clipboardReads = 0;
let press = () => {};
let cursor: { x: number; y: number } | null = null;
const opened: string[] = [];
clipboard.readText = async () => {
  clipboardReads++;
  return copied;
};
clipboard.writeText = async (text: string) => void (copied = text);
globalShortcut.register = (_keys, callback) => {
  press = callback;
  return true;
};
shell.openExternal = async (url) => void opened.push(url);
safeStorage.encryptStringAsync = async (text) => Buffer.from([...text].reverse().join(""));
// The screen can't be used before the app is ready. This runs before the app's own start.
void app.whenReady().then(() => {
  const realCursor = screen.getCursorScreenPoint.bind(screen);
  screen.getCursorScreenPoint = () => cursor ?? realCursor();
});
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith(URL_BASE)) return realFetch(input, init);
  const ok = JSON.stringify([...new Headers(init?.headers)]).includes(GOOD_KEY);
  if (ok && url.includes("/v1/messages") && JSON.parse(String(init?.body)).stream) return draftReply(JSON.parse(JSON.parse(String(init?.body)).messages[0].content), init?.signal);
  if (ok && url.includes("/v1/messages")) {
    await sleep(400);
    const bodyText = String(init?.body);
    if (bodyText.includes("fact-check")) {
      const text = JSON.stringify({
        claims: [
          {
            excerpt: "led the redesign of twelve school streets",
            about: "person",
            supported: true,
            quote: "Led the redesign of twelve school streets",
            aboutMeQuote: "",
            note: "Matches profile",
          },
        ],
      });
      return Response.json({
        id: "msg_chk", type: "message", role: "assistant", model: "claude-opus-5-6", stop_sequence: null,
        content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
    const thin = !bodyText.includes("school streets");
    const angle = { point: "Ask how the school streets came together.", why: "You could ask what she'd do differently.", aboutMeQuote: "" };
    const text = JSON.stringify({
      person: { name: thin ? "Lee Park" : "Ana Ruiz", role: thin ? "" : "Transport Planner", company: thin ? "" : "City of Porto" },
      angles: ["Led the redesign of twelve school streets", "Won an invented award"].map((quote) => ({ ...angle, quote })),
    });
    return Response.json({
      id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", stop_sequence: null,
      content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
    });
  }
  return ok
    ? Response.json({ data: [], has_more: false, first_id: null, last_id: null })
    : Response.json({ type: "error", error: { type: "authentication_error", message: "no" } }, { status: 401 });
};

const DRAFT = "Hey Ana,\n\nI read that you led the redesign of twelve school streets. I'm a biology student looking at how streets change what kids do outside, and I'd love to hear how the first one came together.\n\nWould you be up for a 15-minute chat sometime next week?\n\nThanks,\nJo";
/** Streams a draft a few words at a time, like the real thing. */
function draftReply(asked: { instruction?: string; selected?: object }, signal?: AbortSignal | null): Response {
  const reply = asked.selected
    ? "Could we talk for 10 minutes?"
    : asked.instruction?.includes("shorter")
      ? "Subject: Your school streets\n\nHey Ana,\n\nLoved the school streets work. [[KEEP_1]]\n\nThanks,\nJo"
      : asked.instruction?.includes("robotics")
        ? "Subject: Your robotics project\n\nHey Ana,\n\nHow did the robotics project start?\n\nThanks,\nJo"
        : `Subject: Your school streets\n\n${DRAFT}`;
  const line = (type: string, data: object) =>
    new TextEncoder().encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const message = {
    id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 },
  };
  const body = new ReadableStream({
    async start(stream) {
      stream.enqueue(line("message_start", { message }));
      stream.enqueue(line("content_block_start", { index: 0, content_block: { type: "text", text: "" } }));
      await sleep(700);
      for (const text of reply.match(/\S+\s*/g)!) {
        if (signal?.aborted) return stream.error(signal.reason);
        stream.enqueue(line("content_block_delta", { index: 0, delta: { type: "text_delta", text } }));
        await sleep(20);
      }
      stream.enqueue(line("content_block_stop", { index: 0 }));
      stream.enqueue(line("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 9 } }));
      stream.enqueue(line("message_stop", {}));
      stream.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(check: () => unknown): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for: ${check}`);
}
const check = (name: string, ok: unknown) => {
  assert.ok(ok, name);
  console.log(`✔ ${name}`);
};
async function shot(window: BrowserWindow, name: string) {
  if (!process.env.SCREENSHOTS) return;
  await sleep(350);
  fs.writeFileSync(path.join(process.env.SCREENSHOTS, `${name}.png`), (await window.webContents.capturePage()).toPNG());
}

async function run() {
  const find = (page: string) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === URL_BASE + page);
  await until(() => find("/blob.html")?.isVisible() && find("/"));
  const blob = find("/blob.html")!;
  const panel = find("/")!;
  const js = <T>(window: BrowserWindow, code: string): Promise<T> => window.webContents.executeJavaScript(code);
  const says = (window: BrowserWindow, words: string) =>
    until(async () => (await js<string>(window, "document.body.innerText")).includes(words));
  const click = (label: string) =>
    js(panel, `[...document.querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(label)} && b.offsetParent).click()`);
  const type = async (selector: string, text: string) => {
    await js(panel, `{ const e = document.querySelector(${JSON.stringify(selector)}); e.focus(); e.select(); }`);
    await panel.webContents.insertText(text);
  };
  /** Presses the shortcut again at human speed. Any faster, and the system is still handing over the keyboard. */
  const reopen = async () => {
    await sleep(150);
    press();
    await until(() => panel.isVisible() && panel.isFocused());
  };
  const pasted = (words: string) =>
    until(async () => (await js<string>(panel, `document.querySelector("#source-text")?.value ?? ""`)).includes(words));
  const post = (url: string, body: object = {}) =>
    realFetch(URL_BASE + url, { method: "POST", body: JSON.stringify(body) });

  // The blob
  await says(blob, "Click me");
  await until(() => js(blob, `document.querySelector(".bubble").dataset.shown === "true"`));
  await shot(blob, "blob");
  check("the blob appears on top, with its first hint", blob.isAlwaysOnTop() && !panel.isVisible());
  check("it never takes the keyboard", !blob.isFocusable());
  check("the clipboard isn't read on its own", clipboardReads === 0);
  const setup = (await (await realFetch(`${URL_BASE}/api/setup`)).json()) as { samples: unknown[] };
  check("the test has no real data", setup.samples.length === 0);

  const BUTTON = { x: 286, y: 78 }; // The blob's center when it sits on the right.
  const mouse = async (kind: "mouseDown" | "mouseUp", at = BUTTON) => {
    blob.webContents.sendInputEvent({ type: kind, ...at, button: "left", clickCount: 1 });
    await sleep(60);
  };
  const center = () => {
    const { x, y } = blob.getBounds();
    return { x: x + BUTTON.x, y: y + BUTTON.y };
  };
  cursor = center();
  await mouse("mouseDown");
  await mouse("mouseUp");
  await until(() => panel.isVisible());
  await until(() => js(blob, `document.querySelector(".bubble").dataset.shown === "false"`));
  const beside = panel.getBounds().x + panel.getBounds().width <= center().x;
  check("clicking it opens the panel beside it, and it goes quiet", beside);
  await says(panel, "Hi, I help you write like you");
  await shot(panel, "welcome");

  const before = blob.getBounds();
  await mouse("mouseDown");
  cursor = { x: cursor.x - 60, y: cursor.y - 90 };
  await sleep(120);
  await mouse("mouseUp");
  const moved = blob.getBounds();
  check("dragging moves it without closing the panel", moved.x === before.x - 60 && moved.y === before.y - 90 && panel.isVisible());
  await until(() => fs.existsSync(path.join(profile, "window.json")));
  check("its place is remembered", JSON.parse(fs.readFileSync(path.join(profile, "window.json"), "utf8")).spot.x === moved.x + BUTTON.x);

  const area = screen.getPrimaryDisplay().workArea;
  await mouse("mouseDown");
  cursor = { x: area.x + 10, y: cursor.y };
  await sleep(120);
  await mouse("mouseUp");
  await until(() => js(blob, `document.querySelector(".stage").dataset.side === "left"`));
  check("near the left edge, everything flips to stay on screen", blob.getBounds().x >= area.x && panel.getBounds().x > blob.getBounds().x + 100);

  // Moving the panel, and getting it out of the way
  const reopenByBlob = async () => {
    await js(blob, "window.agent.blob.down()");
    await js(blob, "window.agent.blob.up()");
    await until(() => panel.isVisible() && panel.isFocused());
  };
  check("there's an empty strip to drag it by", await js(panel, `document.elementFromPoint(innerWidth / 2, 10).className === "bar"`));
  const dropped = { x: area.x + 260, y: area.y + 30 };
  panel.setPosition(dropped.x, dropped.y);
  panel.focus();
  await until(() => panel.isFocused());
  const other = new BrowserWindow({ width: 200, height: 120 });
  await js(panel, "window.agent.asking(true)");
  other.focus();
  await until(() => !panel.isFocused());
  await sleep(300);
  check("a pop-up question doesn't put it away", panel.isVisible());
  await js(panel, "window.agent.asking(false)");
  panel.focus();
  await until(() => panel.isFocused());
  await sleep(400);
  other.focus();
  await until(() => !panel.isVisible());
  check("clicking somewhere else puts it away", true);
  other.destroy();
  await sleep(300);
  await reopenByBlob();
  const back = panel.getBounds();
  check("it comes back where you dragged it", Math.abs(back.x - dropped.x) <= 2 && Math.abs(back.y - dropped.y) <= 2);

  // Setting up, guided by the blob
  await click("I understand");
  await says(blob, "Paste 5 messages");
  await click("Samples");
  await type("form textarea", "Hey Sam\n---\nHey Lee");
  await shot(panel, "samples");
  await click("Save 2 samples");
  await says(blob, "3 more");
  await post("/api/samples", { channel: "email", texts: ["Hey Ana", "Hey Max", "Hey Kim"] });
  await says(blob, "Connect me to Claude");
  check("its advice follows your progress", true);

  await click("Voice");
  await says(panel, "Connect Claude");
  await type("input[type=password]", "sk-ant-wrong");
  await click("Connect");
  await says(panel, "didn't accept");
  await shot(panel, "connect");
  await type("input[type=password]", GOOD_KEY);
  await click("Connect");
  await says(blob, "learn your voice?");
  const stored = fs.readFileSync(path.join(profile, "claude-key"), "utf8");
  check("a wrong key is refused, and a good one is stored encrypted", !stored.includes(GOOD_KEY));
  check("the key is cleared from the page", !(await js<string>(panel, "document.documentElement.outerHTML")).includes(GOOD_KEY));

  // The shortcut
  await click("You");
  await type("#about-me", "unsaved words");
  panel.hide();
  press();
  await pasted("school streets");
  await until(() => panel.isVisible() && panel.isFocused());
  await shot(panel, "person");
  check("the shortcut opens the panel with the copied text", true);
  press();
  await until(() => !panel.isVisible());
  copied = "Someone else";
  await reopen();
  await pasted("Someone else");
  await until(() => panel.isVisible());
  panel.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
  await until(() => !panel.isVisible());
  await reopen();
  panel.close();
  check("the shortcut, Esc and close all hide it", !panel.isDestroyed() && !panel.isVisible());
  check("unsaved typing survives", (await js(panel, `document.querySelector("#about-me").value`)) === "unsaved words");

  // Finding a reason to reach out
  copied = ANA;
  press();
  await pasted("school streets");
  await until(() => panel.isFocused());
  await until(() => js(panel, `document.activeElement.textContent === "Find reasons"`));
  check("nothing is saved until you ask", (await (await realFetch(`${URL_BASE}/api/prospects`)).text()) === "[]");
  await click("Find reasons");
  await says(blob, "Looking for a good reason");
  await says(panel, "Why reach out?");
  const cards = () => js<number>(panel, `document.querySelectorAll(".angle").length`);
  check("only the reason with a real quote is shown", (await cards()) === 1);
  await shot(panel, "reasons");
  await js(panel, `document.querySelector(".angle").click()`);
  await until(() => js(panel, `document.querySelector(".angle").getAttribute("aria-pressed") === "true"`));
  await says(panel, "I need to know how you write first");
  await shot(panel, "no-voice");
  await click("Change reason");
  await until(async () => (await js<string>(panel, "document.body.innerText")).includes("Write my own reason"));
  await click("Write my own reason");
  await until(() => js(panel, `document.querySelector("#own-reason") !== null`));
  await type("#own-reason", "We met at a planning meetup");
  copied = "Lee Park";
  press();
  await until(() => !panel.isVisible());
  await reopen();
  await says(panel, "You copied something new");
  check("new copied text doesn't wipe out what you're typing", (await js(panel, `document.querySelector("#own-reason").value`)) === "We met at a planning meetup");
  await click("Use this");
  await until(() => js(panel, `document.querySelector(".angle").textContent.startsWith("We met at")`));
  check("your own reason is saved, picked, and the rest step aside", (await cards()) === 1);
  await click("Switch to it");
  await pasted("Lee Park");
  await click("Find reasons");
  await says(panel, "Nothing specific enough here");
  check("thin text gives no reasons", (await cards()) === 0);
  await shot(panel, "thin");
  await click("Done");
  await says(panel, "Recent");
  await shot(panel, "recent");
  copied = " ";
  await click("Use what I copied");
  await says(panel, "Nothing is copied yet");
  copied = "Sam Okoye\nRuns a repair cafe";
  await click("Use what I copied");
  await pasted("Runs a repair cafe");
  check("a button does the same as the shortcut", true);
  await click("Cancel");

  // Writing a message
  const traits = [{ id: "a", section: "openings", channel: null, text: "Opens with Hey", evidence: [], outOf: 5, status: "confirmed" }];
  const db = new DatabaseSync(path.join(dir, "data", "coffeechat.db"));
  db.prepare("INSERT INTO profiles (status, traits) VALUES ('active', ?)").run(JSON.stringify(traits));
  db.close();
  await click("You");
  await click("Person");
  await js(panel, `[...document.querySelectorAll(".recent button")].find((b) => b.textContent.includes("Ana Ruiz")).click()`);
  await says(panel, "I don't know anything about you yet");
  await click("Add a few facts");
  await until(() => js(panel, `document.querySelector("#about-me").offsetParent !== null`));
  await click("Save");
  await says(panel, "Saved.");
  await click("Person");
  await until(async () => !(await js<string>(panel, "document.body.innerText")).includes("I don't know anything about you yet"));
  await shot(panel, "before-writing");
  await click("Write it");
  await says(panel, "Finding your words");
  await says(blob, "Writing to Ana Ruiz");
  const text = () => js<string>(panel, `document.querySelector("#draft-body")?.value ?? ""`);
  await until(async () => (await text()).includes("Hey Ana"));
  check("words appear while it's still writing", (await text()).length < DRAFT.length);
  await shot(panel, "writing");
  check("you can type a redirect straight away", await js(panel, `document.activeElement.id === "instruction"`));
  await click("Stop");
  await says(panel, "Finish it");
  const partial = await text();
  check("Stop keeps the text so far", partial.startsWith("Hey Ana") && partial.length < DRAFT.length);
  await shot(panel, "stopped");
  await click("Write again");
  await until(async () => (await text()).includes("Hey Ana") && (await js<string>(panel, "document.body.innerText")).includes("Writing…"));
  await type("#instruction", "mention the robotics project instead");
  await shot(panel, "redirecting");
  await click("Redirect");
  await until(async () => (await text()).includes("robotics project start"));
  await says(panel, "Copy message");
  check("a redirect while it's writing takes over", !(await text()).includes("twelve school streets"));
  await click("Write again");
  await until(async () => (await text()) === DRAFT);
  await says(panel, "Copy message");
  check("the whole message arrives, with its subject", (await text()) === DRAFT && (await js(panel, `document.querySelector("[aria-label=Subject]").value`)) === "Your school streets");
  check("the message stayed in view as it grew", await js(panel, `document.querySelector("#draft-body").getBoundingClientRect().bottom <= innerHeight`));
  await shot(panel, "draft");
  await js(panel, "scrollTo(0, 9999)");
  await shot(panel, "draft-end");

  // Correcting it
  await type("#draft-body", DRAFT.replace("I'd love to hear how the first one came together.", "MINE: I bike there daily!"));
  await says(panel, "Keep what I typed");
  await click("Shorter");
  await until(async () => (await text()).includes("Loved the school streets work."));
  await says(panel, "Copy message");
  const kept = "I'm a biology student looking at how streets change what kids do outside, and MINE: I bike there daily!";
  check("Shorter keeps the sentence you typed", (await text()) === `Hey Ana,\n\nLoved the school streets work. ${kept}\n\nThanks,\nJo`);
  await js(panel, `{ const e = document.querySelector("#draft-body"); e.focus(); const i = e.value.indexOf("Loved"); e.setSelectionRange(i, i); }`);
  for (let i = 0; i < 30; i++) {
    for (const type of ["keyDown", "keyUp"] as const) panel.webContents.sendInputEvent({ type, keyCode: "Right", modifiers: ["shift"] });
  }
  await says(panel, "Only this part");
  await shot(panel, "part");
  await type("#instruction", "ask for 10 minutes");
  await click("Change");
  await until(async () => (await text()).includes("10 minutes?"));
  await says(panel, "Copy message");
  check("changing a part leaves the rest alone", (await text()) === `Hey Ana,\n\nCould we talk for 10 minutes? ${kept}\n\nThanks,\nJo`);
  await click("Undo");
  await until(async () => (await text()).includes("Loved the school"));
  await click("Undo");
  await until(async () => (await text()).startsWith("Hey Ana,\n\nI read that") && (await text()).includes("MINE"));
  check("Undo steps back through versions", true);
  await js(panel, `document.querySelector("details").open = true; scrollTo(0, 9999)`);
  await says(panel, "Your edits");
  await shot(panel, "versions");
  await js(panel, `document.querySelector("details").open = false`);
  await type("#draft-body", "Hey Ana,\nMy own words");
  await says(panel, "Saved");
  const stored2 = async () => (await (await realFetch(`${URL_BASE}/api/prospects/1`)).json()) as { drafts: { body: string }[] };
  check("edits save themselves", (await stored2()).drafts[0]!.body === "Hey Ana,\nMy own words");

  // The hardest case: the app is fully active, as it is right after opening it.
  app.focus({ steal: true });
  panel.focus();
  await until(() => panel.isFocused());
  const modifiers: ("meta" | "control")[] = [process.platform === "darwin" ? "meta" : "control"];
  panel.webContents.sendInputEvent({ type: "keyDown", keyCode: "Enter", modifiers });
  await until(() => !panel.isVisible());
  const seconds = () => {
    const db = new DatabaseSync(path.join(dir, "data", "coffeechat.db"));
    const total = Number(db.prepare("SELECT sum(active_seconds) AS n FROM drafts").get()!.n);
    db.close();
    return total;
  };
  await until(() => seconds() > 0);
  check("active time is saved when the panel hides", seconds() < 60);
  check("the copy shortcut copies the message and hides the panel", copied.replaceAll("\r\n", "\n") === "Hey Ana,\nMy own words");
  if (process.platform === "darwin") {
    await until(() => !app.isActive() && blob.isVisible());
    await sleep(300);
    check("your other app gets the keyboard back, and the blob stays", !app.isActive() && blob.isVisible() && !panel.isVisible());
  }
  await reopen();
  await sleep(200);
  check("the shortcut then returns to the draft, not a new person", (await text()) === "Hey Ana,\nMy own words");
  await click("Copy subject");
  await until(() => !panel.isVisible());
  check("the subject copies on its own", copied === "Your school streets");
  await reopen();
  await click("LinkedIn note");
  await says(panel, "notes this month");
  await click("Write it");
  await says(panel, "of 200 characters");
  await js(panel, `document.querySelector(".drafting").scrollIntoView()`);
  await shot(panel, "note");

  // Safety
  for (const window of [blob, panel]) {
    check("a page can't use the computer directly", await js(window, `typeof require === "undefined" && typeof process === "undefined"`));
  }
  await js(panel, `void window.open("https://example.com/")`);
  await until(() => opened.length === 1);
  await js(panel, `void window.open("file:///etc/hosts")`);
  await js(panel, `void (location.href = "https://example.com/")`);
  await sleep(300);
  check("links open in the browser, not the window", panel.webContents.getURL() === `${URL_BASE}/` && opened.length === 1);
  check("the panel fits its width", await js(panel, "document.documentElement.scrollWidth <= innerWidth"));
}

function finish(error?: unknown) {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  if (error) console.error(`✖ ${(error as Error).message}`);
  app.once("quit", () => {
    try {
      fs.rmSync(dir, { recursive: true, maxRetries: 5 });
    } catch {
      // Windows can hold files a moment longer. They're only temporary.
    }
    process.exit(error ? 1 : 0);
  });
  app.quit();
}

await import("../../desktop/main.ts");
run().then(() => finish(), finish);
