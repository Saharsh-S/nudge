// Shared by the server, the desktop app and the screen, so nothing here may use Node.
export type NextStep =
  | { step: "samples"; missing: number }
  | { step: "choose" | "write" | "drafting"; name: string }
  | { step: "follow_up"; name: string; count: number }
  | { step: "welcome" | "connect" | "learn" | "learning" | "finding" | "review" | "about" | "edits" | "ready" };

export type Tab = "today" | "person" | "tracker" | "results" | "samples" | "about" | "voice" | "trial" | "agent";

/** Where in the panel each step happens. */
export const STEP_TABS: Record<NextStep["step"], Tab> = {
  welcome: "samples",
  samples: "samples",
  connect: "agent",
  learn: "voice",
  learning: "voice",
  review: "voice",
  about: "about",
  finding: "person",
  choose: "person",
  write: "person",
  drafting: "person",
  follow_up: "today",
  edits: "voice",
  ready: "today",
};
