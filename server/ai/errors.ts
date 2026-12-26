import Anthropic, { CredentialsError } from "@anthropic-ai/sdk";
import type { AiError } from "./events.ts";

const error = (code: AiError["code"], message: string): AiError => ({ type: "error", code, message });

export const REFUSED = error("refused", "Claude declined this request. Try rewording it.");
export const CUT_OFF = error("cut_off", "The reply was cut off before it finished.");
export const INVALID = error("invalid", "Claude's reply came back in the wrong shape. Retry usually fixes it.");

const NO_CREDENTIALS = error("no_credentials", "The app isn't connected to Claude yet.");
const NO_CREDIT = error(
  "no_credit",
  "Your Claude Console account has a billing problem or no credit. Check Billing at platform.claude.com.",
);

/** Turns any failure into words the user can act on. */
export function explainError(cause: unknown): AiError {
  if (cause instanceof CredentialsError) return NO_CREDENTIALS;
  if (cause instanceof Anthropic.APIConnectionError) {
    return error("offline", "Can't reach Claude. Check your internet connection.");
  }
  if (cause instanceof Anthropic.EnforcedSpendLimitReachedError) {
    return error("spend_limit", "You've reached your monthly Claude spend limit. You can review it in the Console.");
  }
  if (cause instanceof Anthropic.APIError) {
    // Errors that arrive mid-stream have a type but no useful status, so check both.
    const is = (status: number, type: string) => cause.status === status || cause.type === type;
    if (is(401, "authentication_error")) {
      return error("bad_credentials", "Claude didn't accept your sign-in or API key. It may have expired.");
    }
    if (is(402, "billing_error")) return NO_CREDIT;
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
  return error("unknown", "Something went wrong while talking to Claude.");
}
