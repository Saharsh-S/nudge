import type { AgentBridge } from "../../desktop/bridge.ts";

/** Set only inside the desktop app. */
export const agent = (window as { agent?: AgentBridge }).agent;

/** Asks a yes or no question, keeping the panel open even though the pop-up takes the keyboard. */
export function confirmed(question: string): boolean {
  agent?.asking(true);
  try {
    return window.confirm(question);
  } finally {
    agent?.asking(false);
  }
}
