export const IDLE_AFTER = 60_000;

/** Counts time spent working. Stops counting a minute after the last sign of activity. Times are in ms. */
export function createActiveTimer() {
  let countedTo: number | null = null; // null while paused
  let active = 0;
  let total = 0;

  function settle(now: number) {
    if (countedTo === null) return;
    total += Math.max(0, Math.min(now, active + IDLE_AFTER) - countedTo);
    countedTo = now;
  }
  return {
    /** The user did something. */
    note(now: number) {
      settle(now);
      countedTo = now;
      active = now;
    },
    /** The panel was hidden or left. */
    pause(now: number) {
      settle(now);
      countedTo = null;
    },
    /** Whole seconds since last asked. */
    take(now: number): number {
      settle(now);
      const seconds = Math.floor(total / 1000);
      total -= seconds * 1000;
      return seconds;
    },
  };
}
