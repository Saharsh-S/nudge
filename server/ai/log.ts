import Anthropic from "@anthropic-ai/sdk";
import type { Task } from "./config.ts";
import { explainError } from "./errors.ts";
import type { AiError } from "./events.ts";

type Reply = Pick<Anthropic.Beta.BetaMessage, "model" | "usage" | "stop_reason">;

export function logReply(task: Task, { model, usage, stop_reason }: Reply): void {
  console.log(
    `[claude] ${task} ${model} in=${usage.input_tokens} out=${usage.output_tokens} stop=${stop_reason}`,
  );
}

/** Logs a safe summary. The raw error is never logged, because it can carry request details. */
export function logFailure(task: Task, cause: unknown): AiError {
  const error = explainError(cause);
  const id = cause instanceof Anthropic.APIError ? (cause.requestID ?? "none") : "none";
  console.error(`[claude] ${task} failed: ${error.code} (request ${id})`);
  return error;
}
