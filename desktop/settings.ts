import fs from "node:fs";
import path from "node:path";
import { app, type Point } from "electron";

export type Settings = { spot?: Point; blobHidden?: boolean };
const file = () => path.join(app.getPath("userData"), "window.json");

export function loadSettings(): Settings {
  try {
    const saved = JSON.parse(fs.readFileSync(file(), "utf8")) as Settings;
    const valid = Number.isFinite(saved.spot?.x) && Number.isFinite(saved.spot?.y);
    return { ...(valid && { spot: saved.spot! }), blobHidden: saved.blobHidden === true };
  } catch {
    return {};
  }
}

export function saveSettings(settings: Settings): void {
  try {
    fs.writeFileSync(file(), JSON.stringify(settings));
  } catch (error) {
    console.error("Couldn't remember the blob's place:", (error as Error).message);
  }
}
