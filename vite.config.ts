import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { DEV_SCREEN_PORT, HOST, PORT } from "./server/config.ts";

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    rollupOptions: { input: ["web/index.html", "web/blob.html"] },
  },
  server: {
    host: HOST,
    port: DEV_SCREEN_PORT,
    strictPort: true,
    proxy: { "/api": { target: `http://${HOST}:${PORT}`, changeOrigin: true } },
  },
});
