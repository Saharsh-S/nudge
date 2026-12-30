import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { asAiClients, type AiClient } from "./client.ts";
import { effortFor, refusalFallback, type Task } from "./config.ts";
import { CUT_OFF, INVALID, noCredentials, REFUSED } from "./errors.ts";
import type { AiError } from "./events.ts";
import { logFailure, logReply } from "./log.ts";

type Request<T extends z.ZodType> = {
  task: Task;
  system: string;
  prompt: string;
  schema: T;
  signal: AbortSignal;
};

/** Prepares a Zod v4 JSON Schema object for OpenAI strict mode and Gemini responseJsonSchema. */
function cleanJsonSchema(node: unknown, { strictObjects = false } = {}): unknown {
  if (Array.isArray(node)) return node.map((item) => cleanJsonSchema(item, { strictObjects }));
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === "$schema") continue;
    if (key === "minimum" && value === Number.MIN_SAFE_INTEGER) continue;
    if (key === "maximum" && value === Number.MAX_SAFE_INTEGER) continue;
    out[key] = cleanJsonSchema(value, { strictObjects });
  }
  if (strictObjects && out.type === "object" && out.additionalProperties === undefined) {
    out.additionalProperties = false;
  }
  return out;
}

/** Asks the active provider for data in an exact Zod shape. Returns null if the user cancelled. */
export async function askForData<T extends z.ZodType>(
  client: AiClient,
  { task, system, prompt, schema, signal }: Request<T>,
): Promise<{ data: z.infer<T> } | AiError | null> {
  const hub = asAiClients(client);
  const { provider, model } = hub.selection;

  if (provider === "openai") {
    const openai = hub.openai;
    if (!openai) return noCredentials("openai");
    try {
      const jsonSchema = cleanJsonSchema(z.toJSONSchema(schema), { strictObjects: true }) as Record<string, unknown>;
      const reply = await openai.chat.completions.create(
        {
          model,
          messages: [
            { role: "system", content: system },
            { role: "user", content: prompt },
          ],
          response_format: {
            type: "json_schema",
            json_schema: { name: task, strict: true, schema: jsonSchema },
          },
        },
        { signal },
      );
      const choice = reply.choices[0];
      const finishReason = choice?.finish_reason ?? null;
      logReply(task, {
        provider: "openai",
        model: reply.model || model,
        usage: { input_tokens: reply.usage?.prompt_tokens, output_tokens: reply.usage?.completion_tokens },
        stop_reason: finishReason,
      });
      hub.onUsage?.({
        provider: "openai",
        model: reply.model || model,
        task,
        inputTokens: reply.usage?.prompt_tokens ?? 0,
        outputTokens: reply.usage?.completion_tokens ?? 0,
      });
      if (choice?.message?.refusal || finishReason === "content_filter") return REFUSED;
      if (finishReason !== "stop") return CUT_OFF;
      const parsed = schema.safeParse(parseJson(choice?.message.content ?? ""));
      return parsed.success ? { data: parsed.data } : INVALID;
    } catch (cause) {
      if (signal.aborted) {
        console.log(`[openai] ${task} stopped by user`);
        return null;
      }
      return logFailure(task, cause, "openai");
    }
  }

  if (provider === "gemini") {
    const gemini = hub.gemini;
    if (!gemini) return noCredentials("gemini");
    try {
      const jsonSchema = cleanJsonSchema(z.toJSONSchema(schema)) as Record<string, unknown>;
      const reply = await gemini.models.generateContent({
        model,
        contents: prompt,
        config: {
          systemInstruction: system,
          responseMimeType: "application/json",
          responseJsonSchema: jsonSchema,
          abortSignal: signal,
        },
      });
      const finishReason = reply.candidates?.[0]?.finishReason ? String(reply.candidates[0].finishReason) : null;
      logReply(task, {
        provider: "gemini",
        model,
        usage: {
          input_tokens: reply.usageMetadata?.promptTokenCount,
          output_tokens: reply.usageMetadata?.candidatesTokenCount,
        },
        stop_reason: finishReason,
      });
      hub.onUsage?.({
        provider: "gemini",
        model,
        task,
        inputTokens: reply.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: reply.usageMetadata?.candidatesTokenCount ?? 0,
      });
      if (finishReason && /SAFETY|RECITATION|PROHIBITED|BLOCK/i.test(finishReason)) return REFUSED;
      if (finishReason !== "STOP") return CUT_OFF;
      const parsed = schema.safeParse(parseJson(reply.text ?? ""));
      return parsed.success ? { data: parsed.data } : INVALID;
    } catch (cause) {
      if (signal.aborted) {
        console.log(`[gemini] ${task} stopped by user`);
        return null;
      }
      return logFailure(task, cause, "gemini");
    }
  }

  // Claude (Anthropic)
  try {
    const reply = await hub.claude.beta.messages.create(
      {
        model,
        max_tokens: 16000,
        output_config: { ...effortFor(model, task), format: betaZodOutputFormat(schema) },
        ...refusalFallback(model),
        system,
        messages: [{ role: "user", content: prompt }],
      },
      { signal },
    );
    logReply(task, { provider: "claude", model: reply.model, usage: reply.usage, stop_reason: reply.stop_reason });
    hub.onUsage?.({
      provider: "claude",
      model: reply.model || model,
      task,
      inputTokens: reply.usage.input_tokens ?? 0,
      outputTokens: reply.usage.output_tokens ?? 0,
    });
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
    return logFailure(task, cause, "claude");
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
