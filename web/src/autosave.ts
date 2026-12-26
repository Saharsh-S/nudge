export type SaveState = "saved" | "saving" | "failed";

/** Saves shortly after typing pauses. Saves run one at a time, so an older one can't land last. */
export function createAutosave<T>(save: (value: T) => Promise<unknown>, onState: (state: SaveState) => void, delay = 300) {
  let pending: { value: T } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = Promise.resolve();

  async function run() {
    if (!pending) return;
    const next = pending;
    pending = null;
    try {
      await save(next.value);
      if (!pending) onState("saved");
    } catch {
      pending ??= next; // Kept, so the next save includes it.
      onState("failed");
    }
  }
  /** Saves anything waiting right now. */
  function flush(): Promise<void> {
    clearTimeout(timer);
    return (running = running.then(run));
  }
  return {
    flush,
    change(value: T) {
      pending = { value };
      onState("saving");
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), delay);
    },
  };
}
