import fs from "node:fs";
import path from "node:path";
import {
  app,
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  nativeImage,
  type Point,
  screen,
  shell,
  Tray,
} from "electron";
import type { Provider } from "../server/ai/models.ts";
import type { NextStep, Tab } from "../server/nextStepTypes.ts";
import { STEP_TABS } from "../server/nextStepTypes.ts";
import type { BlobState } from "./bridge.ts";
import { connect, deleteAllKeys, loadAllKeys } from "./key.ts";
import { importOldData } from "./oldData.ts";
import { loadSettings, type Settings, saveSettings } from "./settings.ts";

const mac = process.platform === "darwin";
/** Tried in order, because another app may already own one. */
const SHORTCUTS = ["CommandOrControl+Shift+Space", "CommandOrControl+Alt+Shift+C"];
const PANEL = { width: 360, height: 540 };
/** The blob's window also holds its speech bubble. The empty part lets clicks through. */
const BLOB = { width: 340, height: 132 };
/** From the blob's center to the nearest edges of its window. Must match blob.css. */
const REACH = 54;
const GAP = 8;

let server: Awaited<ReturnType<typeof import("../server/start.ts").startServer>>;
let panel: BrowserWindow;
let blob: BrowserWindow;
let tray: Tray; // Kept here so the icon isn't garbage-collected.
let settings: Settings = {};
/** The center of the blob on the screen. */
let spot: Point;
let shortcut = "";
let quitting = false;
let openedAt = 0;
/** Where the panel was last put by the app. Anywhere else means the user moved it. */
let placed: Point = { x: 0, y: 0 };
/** Pop-ups and save windows that have the keyboard. The panel stays open behind them. */
let holds = 0;
let lastCopied = "";

if (app.requestSingleInstanceLock()) {
  app.on("second-instance", () => openPanel());
  app.on("activate", () => openPanel());
  app.on("before-quit", () => (quitting = true));
  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
    server?.stop();
  });
  app.on("window-all-closed", () => {}); // Stay in the background.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => app.quit());
  app.whenReady().then(start).catch((error: Error) => {
    dialog.showErrorBox("CoffeeChat AI couldn't start", error.message);
    app.exit(1);
  });
} else {
  console.log("CoffeeChat AI is already running. Opening it.");
  app.quit();
}

async function start() {
  if (mac) app.dock?.hide(); // It lives in the menu bar.
  // On Mac, copy and paste shortcuts only work if the menu has an Edit section.
  Menu.setApplicationMenu(
    mac ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }]) : null,
  );

  await prepareData();
  // Loaded only now, because it reads the data folder's location straight away.
  const { startServer } = await import("../server/start.ts");
  server = await startServer({
    onChange: announceChange,
    onDeleteKeys: () => deleteAllKeys(server?.ai),
  });
  await loadAllKeys(server.ai);

  settings = loadSettings();
  spot = settings.spot ?? corner(screen.getPrimaryDisplay().workArea);
  const keys = SHORTCUTS.find((candidate) => globalShortcut.register(candidate, () => void onShortcut()));
  shortcut = keys ? describe(keys) : "";

  panel = createPanel();
  blob = createBlob();
  listen();
  createTray();
  screen.on("display-removed", placeBlob);
  screen.on("display-metrics-changed", placeBlob);
  await Promise.all([panel.loadURL(server.url), blob.loadURL(`${server.url}/blob.html`)]);
  placeBlob();
  if (settings.blobHidden) openPanel();
  else blob.showInactive();
  console.log(
    `\nCoffeeChat AI is running. ${shortcut ? `Press ${shortcut} anywhere, or click the blob.` : "Click the blob to open it."}\nPress Ctrl+C here to quit.\n`,
  );
}

/** Keeps data in the system's app folder, and brings over anything saved by earlier versions. */
async function prepareData() {
  // Tests choose their own folder, and must never get a copy of real data.
  if (process.env.COFFEECHAT_DATA_DIR) return;
  const home = app.getPath("userData");
  const data = path.join(home, "data");
  process.env.COFFEECHAT_DATA_DIR = data;
  // The build script leaves this note so an installed app knows where the project's data was.
  const note = path.join(home, "import-from.txt");
  const old = app.isPackaged
    ? fs.existsSync(note) && fs.readFileSync(note, "utf8").trim()
    : path.resolve(import.meta.dirname, "../data");
  if (old && (await importOldData(old, data))) {
    console.log(`Copied your earlier data from ${old}. The old copy is still there.`);
  }
}

// ---------- Windows ----------

function floating(options: BrowserWindowConstructorOptions): BrowserWindow {
  const window = new BrowserWindow({
    show: false,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    // A Mac "panel" can appear over full-screen apps without leaving them.
    ...(mac && { type: "panel" }),
    ...options,
    webPreferences: {
      preload: path.join(import.meta.dirname, "preload.cjs"),
      additionalArguments: [`--shortcut=${encodeURIComponent(shortcut)}`],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (mac) window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });

  const page = window.webContents;
  // These windows only ever show this app. Links open in the normal browser.
  page.on("will-navigate", (event) => {
    if (new URL(event.url).origin !== server.url) event.preventDefault();
  });
  page.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  page.session.setPermissionRequestHandler((_page, _permission, allow) => allow(false));
  return window;
}

function createPanel(): BrowserWindow {
  const window = floating({ ...PANEL, minWidth: 320, minHeight: 380, title: "CoffeeChat AI" });
  window.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    window.hide();
  });
  window.on("show", sendBlobState);
  // Clicking another app puts the panel away, so it's never stuck on top of what you're doing.
  window.on("blur", () => {
    // Opening the panel can lose the keyboard for a moment, so check that it's really gone.
    setTimeout(() => {
      if (quitting || holds > 0 || window.isDestroyed() || !window.isVisible() || window.isFocused()) return;
      window.hide();
    }, Math.max(150, openedAt + 800 - Date.now()));
  });
  window.webContents.session.on("will-download", (_event, item) => {
    holds++;
    item.once("done", release);
  });
  window.on("hide", () => {
    rememberPanel();
    sendBlobState();
    returnKeyboard();
  });
  window.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.key !== "Escape" || input.isComposing) return;
    event.preventDefault();
    window.hide();
  });
  return window;
}

/** Lets go a little late, so the panel has the keyboard back by then. */
const release = () => void setTimeout(() => (holds = Math.max(0, holds - 1)), 300);

/**
 * On Mac, an app can keep the keyboard even with no window to type in. Hiding the whole app hands it
 * back to the one used before, and then the blob returns without taking it again. Windows does this itself.
 */
function returnKeyboard() {
  if (!mac) return;
  // Usually the system does it on its own a moment later. Interrupting that would break reopening.
  setTimeout(() => {
    if (quitting || panel.isVisible() || !app.isActive()) return;
    app.once("did-resign-active", () => app.show());
    app.hide();
  }, 60);
}

function createBlob(): BrowserWindow {
  const window = floating({
    ...BLOB,
    title: "CoffeeChat AI blob",
    transparent: true,
    hasShadow: false,
    resizable: false,
    focusable: false, // Clicking it never takes the keyboard away from what you're doing.
    acceptFirstMouse: true,
  });
  window.on("close", (event) => {
    if (!quitting) event.preventDefault();
  });
  window.setIgnoreMouseEvents(true, { forward: true });
  return window;
}

function listen() {
  let drag: { from: Point; spot: Point; moved: boolean; timer: NodeJS.Timeout } | null = null;

  ipcMain.on("hide-panel", () => panel.hide());
  ipcMain.on("asking", (_event, asking: boolean) => {
    if (asking) holds++;
    else release();
  });
  ipcMain.handle("read-copied", async () => (lastCopied = plain(await clipboard.readText())));
  ipcMain.handle("copy", async (_event, text: string) => {
    // Some Windows apps show Mac-style line breaks as one long line.
    await clipboard.writeText(mac ? text : text.replace(/\r?\n/g, "\r\n"));
    lastCopied = plain(text);
    panel.hide();
  });
  ipcMain.handle("copy-text", async (_event, text: string) => {
    await clipboard.writeText(mac ? text : text.replace(/\r?\n/g, "\r\n"));
    lastCopied = plain(text);
  });
  ipcMain.handle("open-external", async (_event, url: string) => {
    if (!url.startsWith("https://")) return false;
    try {
      await shell.openExternal(url);
      return true;
    } catch {
      return false;
    }
  });
  ipcMain.on("copied-here", (_event, text: string) => {
    if (plain(text)) lastCopied = plain(text);
  });
  ipcMain.handle("connect", async (_event, key: string, rawProvider?: string) => {
    const provider: Provider =
      rawProvider === "openai" || rawProvider === "gemini" ? rawProvider : "claude";
    holds++; // The system may ask for permission to store the key.
    const problem = await connect(server.ai, key, provider).finally(release);
    if (!problem) announceChange();
    return problem;
  });
  // The page reports when the pointer is over the blob or its bubble, and not empty space.
  ipcMain.on("blob-solid", (_event, solid: boolean) => {
    if (!drag) blob.setIgnoreMouseEvents(!solid, { forward: true });
  });
  ipcMain.on("blob-menu", () => Menu.buildFromTemplate(menuItems()).popup({ window: blob }));

  ipcMain.on("blob-down", () => {
    if (drag) clearInterval(drag.timer);
    const from = screen.getCursorScreenPoint();
    const side = blobSide();
    const timer = setInterval(() => {
      if (!drag) return;
      const now = screen.getCursorScreenPoint();
      const x = now.x - drag.from.x;
      const y = now.y - drag.from.y;
      if (!drag.moved && Math.hypot(x, y) < 5) return; // Still a click.
      drag.moved = true;
      spot = { x: drag.spot.x + x, y: drag.spot.y + y };
      blob.setBounds(blobBounds(side));
    }, 16);
    drag = { from, spot, moved: false, timer };
  });
  ipcMain.on("blob-up", () => {
    if (!drag) return;
    clearInterval(drag.timer);
    const { moved } = drag;
    drag = null;
    if (moved) {
      placeBlob();
      // The panel goes back beside the blob.
      settings = { ...settings, spot, panelSpot: undefined };
      if (panel.isVisible()) placePanel();
      saveSettings(settings);
    } else if (panel.isVisible()) panel.hide();
    else void openNextStep();
  });
}

// ---------- Placement ----------

type Area = { x: number; y: number; width: number; height: number };
const corner = (area: Area): Point => ({ x: area.x + area.width - 70, y: area.y + area.height - 80 });
const clamp = (value: number, min: number, max: number) => Math.round(Math.max(min, Math.min(value, max)));
const workArea = () => screen.getDisplayNearestPoint(spot).workArea;

/** The blob faces inward, so its bubble and panel always have room. */
function blobSide(): BlobState["side"] {
  const area = workArea();
  return spot.x < area.x + area.width / 2 ? "left" : "right";
}

function blobBounds(side: BlobState["side"]) {
  return {
    ...BLOB,
    x: Math.round(side === "right" ? spot.x - (BLOB.width - REACH) : spot.x - REACH),
    y: Math.round(spot.y - (BLOB.height - REACH)),
  };
}

function placeBlob() {
  const area = workArea();
  spot = {
    x: clamp(spot.x, area.x + REACH, area.x + area.width - REACH),
    y: clamp(spot.y, area.y + BLOB.height - REACH, area.y + area.height - REACH),
  };
  blob.setBounds(blobBounds(blobSide()));
  sendBlobState();
}

/** Keeps the panel where the user dragged it. */
function rememberPanel() {
  const [x, y] = panel.getPosition() as [number, number];
  // Scaled Windows screens can be a pixel off.
  if (Math.abs(x - placed.x) <= 2 && Math.abs(y - placed.y) <= 2) return;
  placed = { x, y };
  settings = { ...settings, panelSpot: placed };
  saveSettings(settings);
}

function movePanel(x: number, y: number) {
  panel.setPosition(x, y);
  const [left, top] = panel.getPosition() as [number, number];
  placed = { x: left, y: top };
}

/** Where the user left it, if that's on the same screen as the blob. Otherwise beside the blob. */
function placePanel() {
  const area = workArea();
  const { width, height } = panel.getBounds();
  const own = settings.panelSpot;
  if (own) {
    const middle = { x: Math.round(own.x + width / 2), y: Math.round(own.y + height / 2) };
    if (screen.getDisplayNearestPoint(middle).id === screen.getDisplayNearestPoint(spot).id) {
      return movePanel(
        clamp(own.x, area.x, area.x + area.width - width),
        clamp(own.y, area.y, Math.max(area.y, area.y + area.height - height)),
      );
    }
  }
  const x = blobSide() === "right" ? spot.x - REACH - GAP - width : spot.x + REACH + GAP;
  movePanel(
    clamp(x, area.x, area.x + area.width - width),
    clamp(spot.y + REACH - height, area.y, Math.max(area.y, area.y + area.height - height - GAP)),
  );
}

const sendBlobState = () =>
  blob?.webContents.send("blob-state", { side: blobSide(), panelOpen: panel.isVisible() } satisfies BlobState);

// ---------- Actions ----------

function announceChange() {
  // Something can still be saving while the app quits.
  for (const window of [panel, blob]) if (window && !window.isDestroyed()) window.webContents.send("change");
}

function openPanel(tab?: Tab) {
  if (!panel) return;
  // Follow the user to the screen they're working on.
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  if (screen.getDisplayNearestPoint(spot).id !== display.id) {
    spot = corner(display.workArea);
    placeBlob();
  }
  if (tab) panel.webContents.send("open-tab", tab);
  if (!panel.isVisible()) placePanel();
  openedAt = Date.now();
  panel.moveTop();
  panel.show();
  panel.focus();
}

/** Clicking the blob goes straight to whatever it's suggesting. */
async function openNextStep() {
  const next = (await (await fetch(`${server.url}/api/next-step`)).json()) as NextStep;
  openPanel(STEP_TABS[next.step]);
}

const plain = (text: string) => text.replaceAll("\r\n", "\n").trim();

/** What the shortcut does. The clipboard is read only here and for "Use what I copied". */
async function onShortcut() {
  if (!panel) return;
  if (panel.isVisible() && panel.isFocused()) return panel.hide();
  const copied = plain(await clipboard.readText());
  if (copied && copied !== lastCopied) {
    lastCopied = copied;
    panel.webContents.send("copied-text", copied);
  }
  openPanel();
}

// ---------- Menu ----------

function menuItems(): MenuItemConstructorOptions[] {
  return [
    { label: shortcut ? `Open (${shortcut})` : "Open", click: () => openPanel() },
    {
      label: settings.blobHidden ? "Show the blob" : "Hide the blob",
      click() {
        settings = { ...settings, blobHidden: !settings.blobHidden };
        saveSettings(settings);
        if (settings.blobHidden) blob.hide();
        else blob.showInactive();
        updateTray();
      },
    },
    // Only an installed app can start itself.
    ...(app.isPackaged
      ? [
          {
            label: "Start when I log in",
            type: "checkbox" as const,
            checked: app.getLoginItemSettings().openAtLogin,
            click() {
              app.setLoginItemSettings({ openAtLogin: !app.getLoginItemSettings().openAtLogin });
              updateTray();
            },
          },
        ]
      : []),
    { type: "separator" },
    { label: "Quit CoffeeChat AI", click: () => app.quit() },
  ];
}

const updateTray = () => tray.setContextMenu(Menu.buildFromTemplate(menuItems()));

function createTray() {
  // "Template" lets Mac recolor the icon for light and dark menu bars.
  const icon = path.join(import.meta.dirname, "icons", mac ? "trayTemplate.png" : "tray.png");
  tray = new Tray(nativeImage.createFromPath(icon));
  tray.setToolTip("CoffeeChat AI");
  updateTray();
  if (!mac) tray.on("click", () => openPanel());
}

function describe(keys: string): string {
  return keys.replace("CommandOrControl", mac ? "Cmd" : "Ctrl").replace("Alt", mac ? "Option" : "Alt");
}
