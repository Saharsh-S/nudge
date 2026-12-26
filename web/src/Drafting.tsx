import { useCallback, useEffect, useRef, useState } from "react";
import type { AiError } from "../../server/ai/events.ts";
import { CHANNEL_LABELS, CHANNELS, type Channel } from "../../server/channels.ts";
import {
  type Draft,
  type DraftText,
  MAX_BODY_LENGTH,
  MAX_NOTE_LIMIT,
  MAX_SUBJECT_LENGTH,
  MIN_NOTE_LIMIT,
  splitDraft,
} from "../../server/draftTypes.ts";
import type { Tab } from "../../server/nextStepTypes.ts";
import type { Prospect } from "../../server/prospectTypes.ts";
import type { Setup } from "../../server/routes/samples.ts";
import { AiErrorNotice } from "./AiErrorNotice.tsx";
import { agent } from "./agent.ts";
import { api } from "./api.ts";
import { createAutosave, type SaveState } from "./autosave.ts";
import { Blob } from "./Blob.tsx";
import { ConnectClaude } from "./ConnectClaude.tsx";
import { streamEvents } from "./streamEvents.ts";

const COPY_KEYS = navigator.userAgent.includes("Mac") ? "Cmd+Return" : "Ctrl+Enter";
const SAVE_WORDS: Record<SaveState, string> = { saved: "Saved", saving: "Saving…", failed: "Not saved yet" };

type Props = {
  prospect: Prospect;
  /** The reason to write about, if one is picked. */
  angleId: number | undefined;
  setup: Setup;
  onConnected: () => Promise<void>;
  onOpenTab: (tab: Tab) => void;
  onWriting: (writing: boolean) => void;
};

/** Writes, edits and copies the messages for one person. */
export function Drafting({ prospect, angleId, setup, onConnected, onOpenTab, onWriting }: Props) {
  const [drafts, setDrafts] = useState(prospect.drafts);
  const [channel, setChannel] = useState<Channel>(prospect.drafts[0]?.channel ?? "email");
  const [live, setLive] = useState<DraftText | null>(null);
  const [saved, setSaved] = useState<SaveState>("saved");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [aiError, setAiError] = useState<AiError | null>(null);
  const section = useRef<HTMLElement>(null);
  const request = useRef<AbortController | null>(null);
  const [autosave] = useState(() =>
    createAutosave<Draft>(({ id, subject, body }) => api("PUT", `/api/drafts/${id}`, { subject, body }), setSaved),
  );
  const draft = drafts.find((one) => one.channel === channel);

  // Leaving stops the writing, and keeps the last words typed.
  useEffect(
    () => () => {
      request.current?.abort();
      void autosave.flush();
    },
    [autosave],
  );

  function open(next: Channel) {
    void autosave.flush();
    setChannel(next);
    setMessage("");
    setError("");
    setAiError(null);
  }

  function edit(change: Partial<DraftText>) {
    if (!draft) return;
    following.current = false;
    const next = { ...draft, ...change, edited: true };
    setDrafts(drafts.map((one) => (one.id === next.id ? next : one)));
    setMessage("");
    autosave.change(next);
  }

  async function write() {
    if (draft?.edited && !window.confirm("Write it again? This replaces your edits.")) return;
    const controller = new AbortController();
    request.current = controller;
    setLive({ subject: "", body: "" });
    setMessage("");
    setError("");
    setAiError(null);
    onWriting(true);
    following.current = true;
    try {
      await autosave.flush();
      let reply = "";
      for await (const event of streamEvents(`/api/prospects/${prospect.id}/drafts`, { channel }, controller.signal)) {
        if (event.type === "text") {
          reply += event.text;
          setLive(splitDraft(channel, reply));
        } else if (event.type === "error") setAiError(event);
        else {
          setDrafts((await api<Prospect>("GET", `/api/prospects/${prospect.id}`)).drafts);
          setSaved("saved");
        }
      }
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLive(null);
      onWriting(false);
    }
  }

  const copy = useCallback(
    async (text: string, what: string) => {
      setError("");
      try {
        await autosave.flush();
        await (agent ? agent.copy(text) : navigator.clipboard.writeText(text));
        setMessage(`${what} copied. Paste it where you want it.`);
      } catch {
        setError("Couldn't copy it. Select the text and copy it yourself.");
      }
    },
    [autosave],
  );

  const body = live ? "" : (draft?.body ?? "");
  useEffect(() => {
    if (!body.trim()) return;
    const onKey = (event: KeyboardEvent) => {
      // Other tabs stay loaded but hidden.
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || !section.current?.offsetParent) return;
      event.preventDefault();
      void copy(body, "Message");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [body, copy]);

  const started = live !== null && (live.subject !== "" || live.body !== "");
  // Keeps the message in view as it grows, until the user scrolls themselves.
  const following = useRef(false);
  useEffect(() => {
    const stop = () => (following.current = false);
    window.addEventListener("wheel", stop, { passive: true });
    return () => window.removeEventListener("wheel", stop);
  }, []);
  useEffect(() => {
    if (following.current) section.current?.scrollIntoView({ block: "start" });
  }, [live, draft?.id]);

  const shown = live ?? draft;
  const outdated = draft && angleId !== undefined && draft.angleId !== angleId;
  const offline = agent !== undefined && !setup.connected;

  return (
    <section ref={section} className="drafting">
      <h3>Your message</h3>
      <div className="channels" role="group" aria-label="Where you'll send it">
        {CHANNELS.map((one) => (
          <button key={one} type="button" aria-pressed={one === channel} disabled={live !== null} onClick={() => open(one)}>
            {one === "linkedin_note" ? "LinkedIn note" : CHANNEL_LABELS[one]}
          </button>
        ))}
      </div>
      {channel === "linkedin_note" && !live && <NoteLimit limit={setup.noteLimit} onSaved={onConnected} />}

      {aiError && <AiErrorNotice error={aiError} onConnected={onConnected} onRetry={() => void write()} />}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}

      {live && !started && (
        <p role="status" className="starting">
          <Blob size={36} thinking /> Finding your words…
        </p>
      )}
      {shown && (!live || started) && (
        <div className="draft">
          {channel === "email" && (
            <input
              aria-label="Subject"
              placeholder="Subject"
              value={shown.subject}
              readOnly={live !== null}
              maxLength={MAX_SUBJECT_LENGTH}
              onChange={(event) => edit({ subject: event.target.value })}
            />
          )}
          <textarea
            id="draft-body"
            aria-label="Message"
            rows={channel === "linkedin_note" ? 4 : 8}
            value={shown.body}
            readOnly={live !== null}
            maxLength={MAX_BODY_LENGTH}
            onChange={(event) => edit({ body: event.target.value })}
          />
        </div>
      )}

      {live ? (
        <div className="actions">
          {started && (
            <span role="status" className="note">
              Writing…
            </span>
          )}
          <button type="button" className="quiet" onClick={() => request.current?.abort()}>
            Cancel
          </button>
        </div>
      ) : draft ? (
        <>
          <p role="status" className="note">
            {message || `${measure(channel, draft.body, setup.noteLimit)} · ${SAVE_WORDS[saved]}`}
          </p>
          {outdated && <p className="note">You've picked a different reason since. Write it again to use that one.</p>}
          <div className="actions">
            <button type="button" className="primary" disabled={!body.trim()} onClick={() => void copy(body, "Message")}>
              Copy message
            </button>
            {channel === "email" && (
              <button
                type="button"
                disabled={!draft.subject.trim()}
                onClick={() => void copy(draft.subject.trim(), "Subject")}
              >
                Copy subject
              </button>
            )}
            {angleId !== undefined && (
              <button type="button" className="quiet" disabled={offline} onClick={() => void write()}>
                Write again
              </button>
            )}
          </div>
          <p className="note keys">
            <kbd>{COPY_KEYS}</kbd> copies it{agent && " and hides me, so you can paste"}
          </p>
        </>
      ) : !setup.voiceReady ? (
        <>
          <p>I need to know how you write first.</p>
          <button type="button" className="primary" onClick={() => onOpenTab("voice")}>
            Set up my voice
          </button>
        </>
      ) : offline ? (
        !aiError && <ConnectClaude onConnected={() => void onConnected()} />
      ) : (
        <>
          {!setup.aboutMe && (
            <p className="note">
              I don't know anything about you yet, so I can't say who you are.{" "}
              <button type="button" className="quiet link" onClick={() => onOpenTab("about")}>
                Add a few facts
              </button>
            </p>
          )}
          <button type="button" className="primary" onClick={() => void write()}>
            Write it
          </button>
        </>
      )}
    </section>
  );
}

function measure(channel: Channel, body: string, noteLimit: number): string {
  if (channel === "linkedin_note") return `${body.length} of ${noteLimit} characters`;
  const words = body.split(/\s+/).filter(Boolean).length;
  return `${words} ${words === 1 ? "word" : "words"}`;
}

function NoteLimit({ limit, onSaved }: { limit: number; onSaved: () => Promise<void> }) {
  const [value, setValue] = useState(String(limit));
  const [error, setError] = useState("");

  async function save() {
    if (Number(value) === limit) return setError("");
    try {
      await api("PUT", "/api/note-limit", { limit: Number(value) });
      setError("");
      await onSaved();
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  return (
    <>
      <p className="note">
        Free LinkedIn accounts get about five of these a month. Up to{" "}
        <input
          className="limit"
          type="number"
          aria-label="Most characters LinkedIn allows you"
          min={MIN_NOTE_LIMIT}
          max={MAX_NOTE_LIMIT}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onBlur={() => void save()}
        />{" "}
        characters.
      </p>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </>
  );
}
