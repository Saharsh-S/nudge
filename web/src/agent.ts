import type { AgentBridge } from "../../desktop/bridge.ts";

/** Set only inside the desktop app. */
export const agent = (window as { agent?: AgentBridge }).agent;
