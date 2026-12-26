/** What the server sends to the screen: one JSON object per line. */
export type AiError = {
  type: "error";
  code:
    | "no_credentials"
    | "bad_credentials"
    | "no_credit"
    | "spend_limit"
    | "not_allowed"
    | "rate_limited"
    | "busy"
    | "offline"
    | "rejected"
    | "refused"
    | "cut_off"
    | "invalid"
    | "unknown";
  message: string;
};
export type AiEvent = { type: "text"; text: string } | { type: "done" } | AiError;
