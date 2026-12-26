// Runs the API server and the Vite screen together, and stops both together.
import { spawn } from "node:child_process";

const children = [
  spawn(process.execPath, ["--watch", "server/index.ts"], {
    stdio: "inherit",
    env: { ...process.env, COFFEECHAT_DEV: "1" },
  }),
  spawn(process.execPath, ["node_modules/vite/bin/vite.js"], { stdio: "inherit" }),
];

let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  process.exitCode = code;
}
for (const child of children) child.on("exit", (code) => stop(code ?? 0));
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
