import type { DatabaseSync } from "node:sqlite";
import { waitingForDraft } from "./drafts.ts";
import { listDue } from "./followUps.ts";
import { waitingForChoice } from "./prospects.ts";
import { readSamples, readState } from "./profile.ts";
import { MIN_SAMPLES } from "./profileTypes.ts";
import type { NextStep } from "./nextStepTypes.ts";
import { editsWaiting } from "./rules.ts";
import { privacyAccepted, readAboutMe } from "./routes/samples.ts";

/** Things that aren't in the database but change what the user should do next. */
export type Activity = {
  learning: boolean;
  finding: boolean;
  /** Who is being written to right now. */
  drafting: { name: string } | null;
  connected: () => boolean;
  onChange: () => void;
};

/** The one thing worth doing next. Based only on what's in this app. */
export function nextStep(db: DatabaseSync, activity: Activity): NextStep {
  if (!privacyAccepted(db)) return { step: "welcome" };
  if (activity.learning) return { step: "learning" };
  if (activity.finding) return { step: "finding" };
  if (activity.drafting) return { step: "drafting", name: activity.drafting.name };
  const missing = MIN_SAMPLES - readSamples(db).length;
  const { draft, active } = readState(db);
  if (draft) return { step: "review" };
  if (!active) {
    if (missing > 0) return { step: "samples", missing };
    return { step: activity.connected() ? "learn" : "connect" };
  }
  if (!activity.connected()) return { step: "connect" };
  const waiting = waitingForChoice(db);
  if (waiting !== null) return { step: "choose", name: waiting };
  // Asked before writing, because a message has to say who it's from.
  if (!readAboutMe(db)) return { step: "about" };
  const unwritten = waitingForDraft(db);
  if (unwritten !== null) return { step: "write", name: unwritten };
  const due = listDue(db).filter(({ suggest }) => suggest === "follow_up");
  if (due[0]) return { step: "follow_up", name: due[0].name, count: due.length };
  return { step: editsWaiting(db) ? "edits" : "ready" };
}
