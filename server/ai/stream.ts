import type Anthropic from "@anthropic-ai/sdk";
import { EFFORT, MODEL, REFUSAL_FALLBACK, type Task } from "./config.ts";
import { CUT_OFF, REFUSED } from "./errors.ts";
import type { AiEvent } from "./events.ts";
import { logFailure, logReply } from "./log.ts";

type Request = { task: Task; system?: string; prompt: string; signal: AbortSignal };

/** Streams a reply. Always ends with `done` or an error, unless the user stopped it. */
export async function* streamText(
  claude: Anthropic,
  { task, system, prompt, signal }: Request,
): AsyncGenerator<AiEvent> {
  try {
    const stream = claude.beta.messages.stream(
      {
        model: MODEL,
        max_tokens: 16000,
        output_config: { effort: EFFORT[task] },
        ...REFUSAL_FALLBACK,
        ...(system && { system }),
        messages: [{ role: "user", content: prompt }],
      },
      { signal },
    );
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        yield { type: "text", text: event.delta.text };
      }
    }

    const reply = await stream.finalMessage();
    logReply(task, reply);
    if (reply.stop_reason === "end_turn") yield { type: "done" };
    else yield reply.stop_reason === "refusal" ? REFUSED : CUT_OFF;
  } catch (cause) {
    if (signal.aborted) {
      console.log(`[claude] ${task} stopped by user`);
      return;
    }
    yield logFailure(task, cause);
  }
}
