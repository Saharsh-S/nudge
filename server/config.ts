import path from "node:path";

export const HOST = "127.0.0.1";
// The two settings below can be overridden so tests never touch real data.
export const PORT = Number(process.env.COFFEECHAT_PORT ?? 4317);
export const DEV_SCREEN_PORT = 5173;

const root = path.resolve(import.meta.dirname, "..");
export const WEB_DIR = path.join(root, "dist");
export const DB_PATH = path.join(process.env.COFFEECHAT_DATA_DIR ?? path.join(root, "data"), "coffeechat.db");
