import type Anthropic from "@anthropic-ai/sdk";

type Effort = Anthropic.Beta.BetaOutputConfig["effort"];

/** Change the model or effort for the whole app here. */
export const MODEL = "claude-opus-5-6";
const EFFORT = { profile: "medium", angles: "medium", draft: "low", check: "medium", rules: "medium", research: "medium" } satisfies Record<string, Effort>;
export type Task = keyof typeof EFFORT;

/** US dollars for each web search, on top of the tokens. */
export const SEARCH_PRICE = 0.01;

/** Older models take neither setting below, so they only get what they're documented to accept. */
const NO_EFFORT = ["claude-haiku-4-5"];
const REFUSAL_FALLBACK_MODELS = ["claude-opus-5-6"];

export const effortFor = (model: string, task: Task): { effort?: Effort } =>
  NO_EFFORT.includes(model) ? {} : { effort: EFFORT[task] };

/** If a safety check declines a harmless request, another model answers instead. */
export const refusalFallback = (model: string) =>
  REFUSAL_FALLBACK_MODELS.includes(model)
    ? ({ betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } satisfies Partial<Anthropic.Beta.MessageCreateParams>)
    : {};
