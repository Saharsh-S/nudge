// The small see-through window that holds the blob and its speech bubble. Desktop app only.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { BlobState } from "../../desktop/bridge.ts";
import type { NextStep } from "../../server/nextStepTypes.ts";
import { agent } from "./agent.ts";
import { api } from "./api.ts";
import { Blob } from "./Blob.tsx";
import "./blobWindow.css";

const SHOW_FOR = 9000;

function advice(next: NextStep): string {
  switch (next.step) {
    case "welcome":
      return "Hi! Click me and I'll help you get started.";
    case "samples":
      return next.missing === 5
        ? "Paste 5 messages you've sent, so I can learn how you write."
        : `Nice. ${next.missing} more and I can learn your voice.`;
    case "connect":
      return "Connect me to Claude so I can think.";
    case "learn":
      return "That's enough messages. Want me to learn your voice?";
    case "learning":
      return "Reading your messages…";
    case "finding":
      return "Looking for a good reason to reach out…";
    case "choose":
      return `I found reasons to reach out${next.name ? ` to ${next.name}` : ""}. Pick one?`;
    case "write":
      return `Ready when you are. Shall I write to ${next.name || "them"}?`;
    case "follow_up":
      return next.count === 1
        ? `A good day to write to ${next.name || "someone"} again. Want to?`
        : `${next.count} people are ready for a follow-up. Start with ${next.name || "the first"}?`;
    case "drafting":
      return `Writing to ${next.name || "them"}…`;
    case "review":
      return "I think I've got your voice. Check my notes?";
    case "about":
      return "Tell me a little about you.";
    case "edits":
      return "You keep changing some of the same things. Want to look together?";
    case "ready":
      return agent?.shortcut
        ? `Copy the text on someone's profile, then click me or press ${agent.shortcut}.`
        : "Copy the text on someone's profile, then click me.";
  }
}

function BlobWindow() {
  const [next, setNext] = useState<NextStep | null>(null);
  const [state, setState] = useState<BlobState>({ side: "right", panelOpen: false });
  const [hovering, setHovering] = useState(false);
  const [fresh, setFresh] = useState(false);

  useEffect(() => {
    const load = () => void api<NextStep>("GET", "/api/next-step").then(setNext, () => {});
    load();
    // Follow-ups come due as days pass, not only when something is saved.
    const timer = setInterval(load, 30 * 60 * 1000);
    const forget = agent?.onChange(load);
    return () => {
      clearInterval(timer);
      forget?.();
    };
  }, []);
  useEffect(() => agent?.onBlobState(setState), []);

  // Speak up when the advice changes, then go quiet.
  const words = next && advice(next);
  useEffect(() => {
    if (!words || state.panelOpen) return;
    setFresh(true);
    const timer = setTimeout(() => setFresh(false), SHOW_FOR);
    return () => clearTimeout(timer);
  }, [words, state.panelOpen]);

  // Empty space must let clicks through to the app behind.
  useEffect(() => {
    let solid = false;
    const move = (event: MouseEvent) => {
      const now = event.target instanceof Element && event.target.closest("[data-solid]") !== null;
      if (now === solid) return;
      solid = now;
      setHovering(now);
      agent?.blob.solid(now);
    };
    window.addEventListener("mousemove", move);
    return () => window.removeEventListener("mousemove", move);
  }, []);

  const thinking = next !== null && ["learning", "finding", "drafting"].includes(next.step);
  const shown = !state.panelOpen && (hovering || fresh || thinking);
  return (
    <div className="stage" data-side={state.side}>
      <p className="bubble" role="status" data-shown={shown} data-solid={shown ? "" : undefined}>
        {words}
      </p>
      <button
        type="button"
        data-solid=""
        aria-label="Open CoffeeChat AI"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          agent?.blob.down();
        }}
        onLostPointerCapture={() => agent?.blob.up()}
        onContextMenu={(event) => {
          event.preventDefault();
          agent?.blob.menu();
        }}
      >
        <Blob thinking={thinking} />
      </button>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<BlobWindow />);
