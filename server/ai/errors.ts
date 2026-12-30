import Anthropic, { CredentialsError } from "@anthropic-ai/sdk";
import { ApiError as GeminiApiError } from "@google/genai";
import OpenAI from "openai";
import type { AiError } from "./events.ts";
import { type Provider, PROVIDER_CATALOG } from "./models.ts";

const error = (code: AiError["code"], message: string): AiError => ({ type: "error", code, message });

export const REFUSED = error("refused", "The agent declined this request. Try rewording it.");
export const CUT_OFF = error("cut_off", "The reply was cut off before it finished.");
export const INVALID = error("invalid", "The agent's reply came back in the wrong shape. Retry usually fixes it.");

export const noCredentials = (provider: Provider): AiError =>
  error("no_credentials", `The app isn't connected to ${PROVIDER_CATALOG[provider].label} yet.`);

/** Turns any provider failure into plain words the user can act on. */
export function explainError(cause: unknown, provider: Provider = "claude"): AiError {
  const info = PROVIDER_CATALOG[provider];
  const label = info.label;

  if (cause instanceof CredentialsError) return noCredentials("claude");

  // Anthropic (Claude)
  if (cause instanceof Anthropic.APIConnectionError) {
    return error("offline", "Can't reach Claude. Check your internet connection.");
  }
  if (cause instanceof Anthropic.EnforcedSpendLimitReachedError) {
    return error("spend_limit", "You've reached your monthly Claude spend limit. You can review it in the Console.");
  }
  if (cause instanceof Anthropic.APIError) {
    const is = (status: number, type: string) => cause.status === status || cause.type === type;
    if (is(401, "authentication_error")) {
      return error("bad_credentials", "Claude didn't accept your sign-in or API key. It may have expired.");
    }
    if (is(402, "billing_error")) {
      return error("no_credit", "Your Claude Console account has a billing problem or no credit. Check Billing at platform.claude.com.");
    }
    if (is(403, "permission_error")) {
      return error("not_allowed", "Your Claude Console account doesn't have access to this model.");
    }
    if (is(429, "rate_limit_error")) {
      return error("rate_limited", "Too many requests right now. Wait a minute, then retry.");
    }
    if (is(529, "overloaded_error")) return error("busy", "Claude is busy right now. Retry in a moment.");
    if (is(400, "invalid_request_error")) {
      return error(
        "rejected",
        "Claude couldn't accept this request. If your account is new, check that it has credit under Billing at platform.claude.com.",
      );
    }
  }

  // OpenAI (ChatGPT)
  if (cause instanceof OpenAI.APIConnectionError) {
    return error("offline", "Can't reach ChatGPT (OpenAI). Check your internet connection.");
  }
  if (cause instanceof OpenAI.APIError) {
    if (cause.status === 401) {
      return error("bad_credentials", "OpenAI didn't accept your API key. Check it at platform.openai.com.");
    }
    if (cause.status === 402 || cause.code === "insufficient_quota") {
      return error("no_credit", "Your OpenAI account has no remaining credit or billing isn't set up at platform.openai.com.");
    }
    if (cause.status === 403 || cause.status === 404) {
      return error("not_allowed", "Your OpenAI account doesn't have access to this model. Try picking another model in the Agent tab.");
    }
    if (cause.status === 429) {
      return error("rate_limited", "Too many OpenAI requests right now. Wait a minute, then retry.");
    }
    if (cause.status === 503 || cause.status === 500) {
      return error("busy", "OpenAI is busy right now. Retry in a moment.");
    }
    if (cause.status === 400) {
      return error("rejected", "OpenAI couldn't accept this request. Try another model or retry.");
    }
  }

  // Google GenAI (Gemini)
  const geminiStatus =
    cause instanceof GeminiApiError
      ? cause.status
      : provider === "gemini" && cause && typeof cause === "object" && "status" in cause && typeof cause.status === "number"
        ? cause.status
        : null;
  const geminiMessage = cause instanceof Error ? cause.message : "";
  if (geminiStatus !== null) {
    if (geminiStatus === 401 || (geminiStatus === 400 && /api[_ ]?key/i.test(geminiMessage))) {
      return error("bad_credentials", "Gemini didn't accept your API key. Check it at aistudio.google.com.");
    }
    if (geminiStatus === 403) {
      return error(
        "not_allowed",
        "Your Gemini API key doesn't have access to this model (some models require billing). Try Gemini Helium or 3.5 Flash-Lite in the Agent tab.",
      );
    }
    if (geminiStatus === 404) {
      return error(
        "not_allowed",
        "That Gemini model isn't available on your account or has been retired. Try Gemini Helium or 3.5 Flash-Lite in the Agent tab.",
      );
    }
    if (geminiStatus === 429) {
      return error("rate_limited", "Gemini rate limit reached. Wait a moment, then retry.");
    }
    if (geminiStatus === 500 || geminiStatus === 502 || geminiStatus === 503 || geminiStatus === 504) {
      return error("busy", "Gemini is busy right now. Retry in a moment.");
    }
    if (geminiStatus === 400) {
      return error("rejected", "Gemini couldn't accept this request. Try another model in the Agent tab or retry.");
    }
  }

  // Generic network failure from fetch inside Gemini/OpenAI SDKs
  if (cause instanceof TypeError && /fetch|network/i.test(cause.message)) {
    return error("offline", `Can't reach ${label}. Check your internet connection.`);
  }

  return error("unknown", `Something went wrong while talking to ${label}.`);
}
