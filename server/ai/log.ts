import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import type { Task } from "./config.ts";
import { explainError } from "./errors.ts";
import type { AiError } from "./events.ts";
import type { Provider } from "./models.ts";

type ReplySummary = {
  provider?: Provider;
  model: string;
  usage: { input_tokens?: number | null; output_tokens?: number | null };
  stop_reason: string | null;
};

type LogSink = (category: string, message: string) => void;

let logSink: LogSink | null = null;

/** Attaches a sink (such as app.log) to receive safe, message-free AI activity lines. */
export function setLogSink(sink: LogSink | null): void {
  logSink = sink;
}

export function logReply(task: Task, { provider = "claude", model, usage, stop_reason }: ReplySummary): void {
  const line = `[${provider}] ${task} ${model} in=${usage.input_tokens ?? 0} out=${usage.output_tokens ?? 0} stop=${stop_reason}`;
  console.log(line);
  logSink?.("ai", line);
}

/** Logs a safe summary. The raw error is never logged, because it can carry request details or keys. */
export function logFailure(task: Task, cause: unknown, provider: Provider = "claude"): AiError {
  const error = explainError(cause, provider);
  const id =
    cause instanceof Anthropic.APIError || cause instanceof OpenAI.APIError
      ? (cause.requestID ?? "none")
      : "none";
  const status =
    cause && typeof cause === "object" && "status" in cause && typeof cause.status === "number"
      ? ` status=${cause.status}`
      : "";
  const line = `[${provider}] ${task} failed: ${error.code}${status} (request ${id})`;
  console.error(line);
  logSink?.("error", line);
  return error;
}
