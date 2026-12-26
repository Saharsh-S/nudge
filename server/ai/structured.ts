import type Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import { EFFORT, MODEL, REFUSAL_FALLBACK, type Task } from "./config.ts";
import { CUT_OFF, INVALID, REFUSED } from "./errors.ts";
import type { AiError } from "./events.ts";
import { logFailure, logReply } from "./log.ts";

type Request<T extends z.ZodType> = {
  task: Task;
  system: string;
  prompt: string;
  schema: T;
  signal: AbortSignal;
};

/** Asks for data in an exact shape. Returns null if the user cancelled. */
export async function askForData<T extends z.ZodType>(
  claude: Anthropic,
  { task, system, prompt, schema, signal }: Request<T>,
): Promise<{ data: z.infer<T> } | AiError | null> {
  try {
    const reply = await claude.beta.messages.create(
      {
        model: MODEL,
        max_tokens: 16000,
        output_config: { effort: EFFORT[task], format: betaZodOutputFormat(schema) },
        ...REFUSAL_FALLBACK,
        system,
        messages: [{ role: "user", content: prompt }],
      },
      { signal },
    );
    logReply(task, reply);
    if (reply.stop_reason === "refusal") return REFUSED;
    if (reply.stop_reason === "schema_enforcement_failed") return INVALID;
    if (reply.stop_reason !== "end_turn") return CUT_OFF;

    const text = reply.content.map((block) => (block.type === "text" ? block.text : "")).join("");
    const parsed = schema.safeParse(parseJson(text));
    return parsed.success ? { data: parsed.data } : INVALID;
  } catch (cause) {
    if (signal.aborted) {
      console.log(`[claude] ${task} stopped by user`);
      return null;
    }
    return logFailure(task, cause);
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
