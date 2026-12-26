// The browser version, used for development and testing. `npm start` opens the desktop app instead.
import { startServer } from "./start.ts";

const dev = process.env.COFFEECHAT_DEV === "1";
try {
  const { url, stop } = await startServer({ dev });
  if (!dev) console.log(`\nCoffeeChat AI is running at ${url}\nPress Ctrl+C to stop.\n`);
  // SIGHUP: the terminal window was closed.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      stop();
      process.exit(0);
    });
  }
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
