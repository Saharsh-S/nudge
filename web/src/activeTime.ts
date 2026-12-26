/** Default inactivity threshold: pause counting after 60 seconds without activity. */
export const IDLE_LIMIT_MS = 60_000;

export type ActiveTimer = {
  /** Call when the user types, clicks, selects, or starts/redirects a draft. */
  activity: () => void;
  /** Call when the window blurs, hides, or the user leaves this draft. */
  pause: () => void;
  /** Returns total accumulated active seconds, excluding idle gaps beyond `idleMs`. */
  seconds: () => number;
  /** Whether the timer is currently counting (not paused and within the idle window). */
  isActive: () => boolean;
};

/**
 * Tracks active drafting time in whole seconds, starting from `initialSeconds`.
 * Automatically stops counting once `idleMs` (default 60s) elapse without `activity()`.
 */
export function createActiveTimer(
  initialSeconds = 0,
  { idleMs = IDLE_LIMIT_MS, now = Date.now }: { idleMs?: number; now?: () => number } = {},
): ActiveTimer {
  let activeMs = Math.max(0, initialSeconds) * 1000;
  let lastActivityAt: number | null = null;
  let lastAccountedAt: number | null = null;

  function advance(t: number): void {
    if (lastActivityAt === null || lastAccountedAt === null) return;
    const activeUntil = Math.min(t, lastActivityAt + idleMs);
    if (activeUntil > lastAccountedAt) {
      activeMs += activeUntil - lastAccountedAt;
    }
    lastAccountedAt = t;
  }

  return {
    activity() {
      const t = now();
      advance(t);
      lastActivityAt = t;
      lastAccountedAt = t;
    },
    pause() {
      const t = now();
      advance(t);
      lastActivityAt = null;
      lastAccountedAt = null;
    },
    seconds() {
      advance(now());
      return Math.floor(activeMs / 1000);
    },
    isActive() {
      if (lastActivityAt === null) return false;
      return now() - lastActivityAt < idleMs;
    },
  };
}

export function formatActiveTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}
