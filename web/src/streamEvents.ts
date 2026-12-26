import type { AiError } from "../../server/ai/events.ts";

const LOST: AiError = {
  type: "error",
  code: "unknown",
  message: "Lost contact with the app's server. Check that it's still running in the terminal.",
};

/** Posts to the server and yields each event as it arrives. Aborting `signal` ends it quietly. */
export async function* streamEvents<T extends { type: string }>(
  url: string,
  body: unknown,
  signal: AbortSignal,
): AsyncGenerator<T | AiError> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok || !response.body) {
      const { error } = (await response.json().catch(() => ({}))) as { error?: string };
      yield error ? { type: "error", code: "unknown", message: error } : LOST;
      return;
    }

    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    let finished = false;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (buffer + value).split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        const event = JSON.parse(line) as T;
        if (event.type === "done" || event.type === "error") finished = true;
        yield event;
      }
    }
    if (!finished) yield LOST;
  } catch {
    if (!signal.aborted) yield LOST;
  }
}
