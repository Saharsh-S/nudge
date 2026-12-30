import fs from "node:fs";
import path from "node:path";
import { app, type Point } from "electron";

export type Settings = { spot?: Point; panelSpot?: Point; blobHidden?: boolean };
const file = () => path.join(app.getPath("userData"), "window.json");

export function loadSettings(): Settings {
  try {
    const saved = JSON.parse(fs.readFileSync(file(), "utf8")) as Settings;
    const valid = (point?: Point) => Number.isFinite(point?.x) && Number.isFinite(point?.y);
    return {
      ...(valid(saved.spot) && { spot: saved.spot! }),
      ...(valid(saved.panelSpot) && { panelSpot: saved.panelSpot! }),
      blobHidden: saved.blobHidden === true,
    };
  } catch {
    return {};
  }
}

export function saveSettings(settings: Settings): void {
  try {
    fs.writeFileSync(file(), JSON.stringify(settings));
  } catch (error) {
    console.error("Couldn't remember where things were:", (error as Error).message);
  }
}
