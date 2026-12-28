// Shared by the server and the screen, so nothing here may use Node or the database.
import type { Draft } from "./draftTypes.ts";
import type { Finding, Research } from "./researchTypes.ts";

export type Angle = {
  id: number;
  origin: "ai" | "user";
  /** What to mention. */
  point: string;
  /** Why it suits the user. */
  why: string;
  /** The exact words it's based on. Empty only for the user's own. */
  quote: string;
  chosen: boolean;
};
/** How finding reasons is going for someone saved for later. */
export type Prep = "ready" | "pending" | "failed";
export type Person = { name: string; role: string; company: string };
export type Prospect = Person & {
  id: number;
  email: string;
  doNotContact: boolean;
  prep: Prep;
  sourceText: string;
  sourceUrl: string;
  angles: Angle[];
  drafts: Draft[];
  findings: Finding[];
  research: Research;
};
export type ProspectSummary = Person & { id: number; chosen: boolean; doNotContact: boolean };

export const MAX_SOURCE_LENGTH = 50_000;
export const MAX_POINT_LENGTH = 500;
