// Makes an installer for this computer's system, in the release folder.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const run = (script, ...args) => {
  const { status } = spawnSync(process.execPath, [path.join(root, script), ...args], { cwd: root, stdio: "inherit" });
  if (status !== 0) process.exit(status ?? 1);
};

run("scripts/check-node.mjs");
run("node_modules/vite/bin/vite.js", "build", "--logLevel", "warn");
run("node_modules/electron-builder/cli.js", "--publish", "never", ...process.argv.slice(2));

// Tells the installed app where earlier versions kept their data, so it can copy it on first start.
// This note stays on this computer. The installer itself holds no personal data.
const data = path.join(root, "data");
if (fs.existsSync(path.join(data, "coffeechat.db"))) {
  const folders = { darwin: path.join(os.homedir(), "Library", "Application Support"), win32: process.env.APPDATA };
  const home = path.join(folders[process.platform] ?? path.join(os.homedir(), ".config"), "CoffeeChat AI");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "import-from.txt"), data);
}
console.log(`\nDone. Your installer is in ${path.join(root, "release")}\n`);
