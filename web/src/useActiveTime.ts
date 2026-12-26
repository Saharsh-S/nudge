import { type RefObject, useEffect, useRef, useState } from "react";
import { createActiveTimer } from "./activeTime.ts";
import { api } from "./api.ts";

const SAVE_EVERY = 15_000;
const SIGNS = ["keydown", "pointerdown", "pointermove", "wheel"] as const;

/** Adds up the time spent on a draft while its section is on screen and in use. Returns a flush callback. */
export function useActiveTime(section: RefObject<HTMLElement | null>, draftId: number | undefined): () => number {
  const [timer] = useState(createActiveTimer);
  const id = useRef(draftId);
  id.current = draftId;

  useEffect(() => {
    // Time before the first draft exists is kept, and added once there's one to add it to.
    const save = () => {
      if (id.current === undefined) return;
      const seconds = timer.take(Date.now());
      if (seconds > 0) void api("POST", `/api/drafts/${id.current}/time`, { seconds }).catch(() => {});
    };
    const note = () => {
      if (section.current?.offsetParent) timer.note(Date.now());
      else timer.pause(Date.now()); // On another tab.
    };
    const onHide = () => {
      if (!document.hidden) return;
      timer.pause(Date.now());
      save();
    };
    for (const sign of SIGNS) window.addEventListener(sign, note, { passive: true });
    document.addEventListener("visibilitychange", onHide);
    const interval = setInterval(save, SAVE_EVERY);
    note();
    return () => {
      for (const sign of SIGNS) window.removeEventListener(sign, note);
      document.removeEventListener("visibilitychange", onHide);
      clearInterval(interval);
      timer.pause(Date.now());
      save();
    };
  }, [timer, section]);

  return () => timer.take(Date.now());
}
