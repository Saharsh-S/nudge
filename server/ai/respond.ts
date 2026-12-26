import type { AiEvent } from "./events.ts";

/** Sends events as they happen. When the browser disconnects, `signal` cancels the work. */
export function streamEvents(start: (signal: AbortSignal) => AsyncGenerator<AiEvent>): Response {
  const controller = new AbortController();
  const events = start(controller.signal);
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(stream) {
      const { value, done } = await events.next();
      if (controller.signal.aborted) return;
      if (done) stream.close();
      else stream.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
    },
    cancel() {
      controller.abort();
      // Finishes the work even if it was paused between events, so its cleanup always runs.
      void events.return(undefined).catch(() => {});
    },
  });
  return new Response(body, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });
}
