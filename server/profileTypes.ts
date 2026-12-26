// Shared by the server and the screen, so nothing here may use Node or the database.
import type { Channel } from "./channels.ts";

export const SECTIONS = ["overall", "sentences", "vocabulary", "openings", "asks", "avoid"] as const;
export type Section = (typeof SECTIONS)[number];
export const SECTION_LABELS: Record<Section, string> = {
  overall: "Overall voice",
  sentences: "Sentences",
  vocabulary: "Vocabulary",
  openings: "Openings and sign-offs",
  asks: "How you ask",
  avoid: "Things to avoid",
};

export const MIN_SAMPLES = 5;
/** Fewer than this can't show a habit for one channel. */
export const MIN_CHANNEL_SAMPLES = 2;

export type Evidence = { sampleId: number; quote: string };
export type Trait = {
  id: string;
  section: Section;
  /** null means it applies everywhere. */
  channel: Channel | null;
  text: string;
  /** At most one quote per sample. */
  evidence: Evidence[];
  /** How many samples were looked at for this trait. */
  outOf: number;
  /** Only confirmed and edited traits are ever used for drafting. */
  status: "pending" | "confirmed" | "edited" | "rejected";
};
export type Profile = { id: number; traits: Trait[]; createdAt: string; approvedAt: string | null };
export type ProfileState = {
  draft: Profile | null;
  active: Profile | null;
  archived: { id: number; approvedAt: string | null; used: number }[];
};

export const isUsed = (trait: Trait) => trait.status === "confirmed" || trait.status === "edited";

export function confidence({ evidence, outOf }: Trait): "high" | "medium" | "low" {
  if (evidence.length <= 1) return "low";
  return evidence.length >= 3 && evidence.length >= outOf / 2 ? "high" : "medium";
}
