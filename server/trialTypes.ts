// Shared by the server and the screen, so nothing here may use Node or the database.
import type { Channel } from "./channels.ts";

export const TRIAL_GOAL = 20;
export const TRIAL_SOUNDS_LIKE_ME_TARGET = 14;
export const TRIAL_MAX_MEDIAN_MINUTES = 3;

export const RATINGS = ["sounds_like_me", "close", "not_me"] as const;
export type Rating = (typeof RATINGS)[number];
export const RATING_LABELS: Record<Rating, string> = {
  sounds_like_me: "Sounds like me",
  close: "Close",
  not_me: "Not me",
};

export const REASONS = ["too_formal", "too_casual", "too_long", "too_generic", "wrong_wording"] as const;
export type Reason = (typeof REASONS)[number];
export const REASON_LABELS: Record<Reason, string> = {
  too_formal: "Too formal",
  too_casual: "Too casual",
  too_long: "Too long",
  too_generic: "Too generic",
  wrong_wording: "Wrong wording",
};

export type SentRecord = {
  eventId: number;
  sentAt: string;
  activeSeconds: number;
  rating: Rating | null;
  reasons: Reason[];
  /** Whether it was saved as a writing sample. */
  savedAsSample: boolean;
};

export type TrialMessageRow = {
  eventId: number;
  prospectName: string;
  channel: Channel;
  activeSeconds: number;
  rating: Rating | null;
  reasons: Reason[];
  sentAt: string;
};

export type TrialSummary = {
  goal: number;
  sentCount: number;
  ratedCount: number;
  medianActiveMinutes: number | null;
  usualMinutes: number | null;
  ratings: Record<Rating, number>;
  commonReasons: { reason: Reason; count: number }[];
  estimatedCostUsd: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  messages: TrialMessageRow[];
};

/** Approximate USD cost per 1M tokens [input, output, input read from the cache]. Update these if the prices change. */
const MODEL_RATES_PER_MILLION: Record<string, readonly [number, number, number?]> = {
  "claude-opus-5-6": [4, 20, 0.2],
  "claude-sonnet-4-6": [3, 15, 0.3],
  "claude-haiku-4-5": [1, 5, 0.1],
  "gpt-5": [1.25, 10],
  "gpt-4.1": [2, 8],
  "gpt-4.1-mini": [0.4, 1.6],
  "gemini-helium": [1.5, 7.5],
  "gemini-3.5-flash-lite": [0.3, 2.5],
  "gemini-3.8-flash": [0.75, 3.75],
  "gemini-4-neon": [2, 12],
  "gemini-4-carbon": [4, 20],
  "gemini-2.5-pro": [1.25, 10],
  "gemini-2.5-flash": [0.15, 0.6],
  "gemini-2.5-flash-lite": [0.075, 0.3],
};
const FALLBACK_RATE: readonly [number, number, number?] = [3, 15];

export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number, cachedTokens = 0): number {
  const [inRate, outRate, cachedRate = inRate] = MODEL_RATES_PER_MILLION[model] ?? FALLBACK_RATE;
  return (Math.max(0, inputTokens) * inRate + Math.max(0, outputTokens) * outRate + Math.max(0, cachedTokens) * cachedRate) / 1_000_000;
}

/** Exact median of `secondsList` converted to minutes, rounded to 1 decimal place. */
export function medianMinutes(secondsList: number[]): number | null {
  if (secondsList.length === 0) return null;
  const sorted = [...secondsList].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const medianSeconds =
    sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.round((medianSeconds / 60) * 10) / 10;
}

export function formatUsd(amount: number): string {
  if (amount === 0) return "$0.00";
  if (amount < 0.01) return "<$0.01";
  return `$${amount.toFixed(2)}`;
}
