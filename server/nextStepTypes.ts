// Shared by the server, the desktop app and the screen, so nothing here may use Node.
export type NextStep =
  | { step: "samples"; missing: number }
  | { step: "choose" | "write" | "drafting"; name: string }
  | { step: "welcome" | "connect" | "learn" | "learning" | "finding" | "review" | "about" | "ready" };

export type Tab = "person" | "tracker" | "samples" | "about" | "voice" | "trial" | "agent";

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
  ready: "person",
};
