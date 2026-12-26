import type Anthropic from "@anthropic-ai/sdk";

type Effort = Anthropic.Beta.BetaOutputConfig["effort"];

/** Change the model or effort for the whole app here. */
export const MODEL = "claude-opus-5-6";
export const EFFORT = { profile: "medium", angles: "medium", draft: "low", check: "medium" } satisfies Record<string, Effort>;
export type Task = keyof typeof EFFORT;

/** If a safety check declines a harmless request, another model answers instead. */
export const REFUSAL_FALLBACK = {
  betas: ["server-side-fallback-2026-07-01"],
  fallbacks: "default",
} satisfies Partial<Anthropic.Beta.MessageCreateParams>;
