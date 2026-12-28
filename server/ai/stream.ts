import { asAiClients, type AiClient } from "./client.ts";
import { effortFor, refusalFallback, type Task } from "./config.ts";
import { CUT_OFF, noCredentials, REFUSED } from "./errors.ts";
import type { AiEvent } from "./events.ts";
import { logFailure, logReply } from "./log.ts";

type Request = { task: Task; system?: string; prompt: string; signal: AbortSignal };

/** Streams a reply from the active provider (Claude, ChatGPT, or Gemini). Always ends with `done` or an error, unless stopped. */
export async function* streamText(client: AiClient, { task, system, prompt, signal }: Request): AsyncGenerator<AiEvent> {
  const hub = asAiClients(client);
  const { provider, model } = hub.selection;

  if (provider === "openai") {
    const openai = hub.openai;
    if (!openai) {
      yield noCredentials("openai");
      return;
    }
    try {
      const stream = await openai.chat.completions.create(
        {
          model,
          messages: [
            ...(system ? [{ role: "system" as const, content: system }] : []),
            { role: "user" as const, content: prompt },
          ],
          stream: true,
          stream_options: { include_usage: true },
        },
        { signal },
      );
      let finishReason: string | null = null;
      let inputTokens = 0;
      let outputTokens = 0;
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta?.content;
        if (delta) yield { type: "text", text: delta };
        const reason = chunk.choices[0]?.finish_reason;
        if (reason) finishReason = reason;
        if (chunk.usage) {
          inputTokens = chunk.usage.prompt_tokens ?? inputTokens;
          outputTokens = chunk.usage.completion_tokens ?? outputTokens;
        }
      }
      logReply(task, {
        provider: "openai",
        model,
        usage: { input_tokens: inputTokens, output_tokens: outputTokens },
        stop_reason: finishReason,
      });
      hub.onUsage?.({ provider: "openai", model, task, inputTokens, outputTokens });
      if (finishReason === "stop") yield { type: "done" };
      else yield finishReason === "content_filter" ? REFUSED : CUT_OFF;
    } catch (cause) {
      if (signal.aborted) {
        console.log(`[openai] ${task} stopped by user`);
        return;
      }
      yield logFailure(task, cause, "openai");
    }
    return;
  }

  if (provider === "gemini") {
    const gemini = hub.gemini;
    if (!gemini) {
      yield noCredentials("gemini");
      return;
    }
    try {
      const stream = await gemini.models.generateContentStream({
        model,
        contents: prompt,
        config: {
          ...(system && { systemInstruction: system }),
          abortSignal: signal,
        },
      });
      let finishReason: string | null = null;
      let inputTokens = 0;
      let outputTokens = 0;
      for await (const chunk of stream) {
        if (chunk.text) yield { type: "text", text: chunk.text };
        const reason = chunk.candidates?.[0]?.finishReason;
        if (reason) finishReason = String(reason);
        if (chunk.usageMetadata) {
          inputTokens = chunk.usageMetadata.promptTokenCount ?? inputTokens;
          outputTokens = chunk.usageMetadata.candidatesTokenCount ?? outputTokens;
        }
      }
      logReply(task, {
        provider: "gemini",
        model,
        usage: { input_tokens: inputTokens, output_tokens: outputTokens },
        stop_reason: finishReason,
      });
      hub.onUsage?.({ provider: "gemini", model, task, inputTokens, outputTokens });
      if (finishReason === "STOP") yield { type: "done" };
      else if (finishReason && /SAFETY|RECITATION|PROHIBITED|BLOCK/i.test(finishReason)) yield REFUSED;
      else yield CUT_OFF;
    } catch (cause) {
      if (signal.aborted) {
        console.log(`[gemini] ${task} stopped by user`);
        return;
      }
      yield logFailure(task, cause, "gemini");
    }
    return;
  }

  // Claude (Anthropic)
  try {
    const stream = hub.claude.beta.messages.stream(
      {
        model,
        max_tokens: 16000,
        output_config: effortFor(model, task),
        ...refusalFallback(model),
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
    logReply(task, { provider: "claude", model: reply.model, usage: reply.usage, stop_reason: reply.stop_reason });
    hub.onUsage?.({
      provider: "claude",
      model: reply.model || model,
      task,
      inputTokens: reply.usage.input_tokens ?? 0,
      outputTokens: reply.usage.output_tokens ?? 0,
    });
    if (reply.stop_reason === "end_turn") yield { type: "done" };
    else yield reply.stop_reason === "refusal" ? REFUSED : CUT_OFF;
  } catch (cause) {
    if (signal.aborted) {
      console.log(`[claude] ${task} stopped by user`);
      return;
    }
    yield logFailure(task, cause, "claude");
  }
}
