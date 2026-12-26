import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { AiError } from "../../server/ai/events.ts";
import { CHANNEL_LABELS, CHANNELS, type Channel } from "../../server/channels.ts";
import {
  type Draft,
  type DraftText,
  type DraftVersion,
  findProtectedLines,
  MAX_BODY_LENGTH,
  MAX_INSTRUCTION_LENGTH,
  MAX_NOTE_LIMIT,
  MAX_SUBJECT_LENGTH,
  MIN_NOTE_LIMIT,
  QUICK_REWRITES,
  replaceSelection,
  splitDraft,
  type TextSelection,
} from "../../server/draftTypes.ts";
import type { Tab } from "../../server/nextStepTypes.ts";
import type { Prospect } from "../../server/prospectTypes.ts";
import type { Setup } from "../../server/routes/samples.ts";
import { createActiveTimer, formatActiveTime } from "./activeTime.ts";
import { AiErrorNotice } from "./AiErrorNotice.tsx";
import { agent } from "./agent.ts";
import { api } from "./api.ts";
import { createAutosave, type SaveState } from "./autosave.ts";
import { Blob } from "./Blob.tsx";
import { ConnectClaude } from "./ConnectClaude.tsx";
import { streamEvents } from "./streamEvents.ts";

const MAC = navigator.userAgent.includes("Mac");
const COPY_KEYS = MAC ? "Cmd+Return" : "Ctrl+Enter";
const STOP_KEYS = MAC ? "Cmd+." : "Ctrl+.";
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

type ActiveSelection = TextSelection & { text: string };
type RetryAction = () => Promise<void>;

/** Writes, stops, redirects, edits, tracks time and copies the messages for one person. */
export function Drafting({ prospect, angleId, setup, onConnected, onOpenTab, onWriting }: Props) {
  const [drafts, setDrafts] = useState(prospect.drafts);
  const [channel, setChannel] = useState<Channel>(prospect.drafts[0]?.channel ?? "email");
  const [live, setLive] = useState<DraftText | null>(null);
  const [instruction, setInstruction] = useState("");
  const [replaceUserText, setReplaceUserText] = useState(false);
  const [selection, setSelection] = useState<ActiveSelection | null>(null);
  const [saved, setSaved] = useState<SaveState>("saved");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [aiError, setAiError] = useState<AiError | null>(null);
  const [activeSeconds, setActiveSeconds] = useState(prospect.drafts[0]?.activeSeconds ?? 0);

  const section = useRef<HTMLElement>(null);
  const bodyField = useRef<HTMLTextAreaElement>(null);
  const instructionField = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const inFlight = useRef<Promise<void>>(Promise.resolve());
  const liveRef = useRef<DraftText | null>(null);
  const lastRetry = useRef<RetryAction | null>(null);
  liveRef.current = live;

  const draft = drafts.find((one) => one.channel === channel);
  const draftIdRef = useRef<number | undefined>(draft?.id);
  draftIdRef.current = draft?.id;

  const timerRef = useRef(createActiveTimer(draft?.activeSeconds ?? 0));
  const lastSavedSeconds = useRef(draft?.activeSeconds ?? 0);

  const flushTime = useCallback(async (id = draftIdRef.current) => {
    if (!id) return;
    const secs = timerRef.current.seconds();
    setActiveSeconds(secs);
    if (secs <= lastSavedSeconds.current) return;
    try {
      await api("POST", `/api/drafts/${id}/time`, { activeSeconds: secs });
      lastSavedSeconds.current = secs;
    } catch {
      // Quietly retry on the next flush or edit.
    }
  }, []);

  const [autosave] = useState(() =>
    createAutosave<Draft>(
      async ({ id, subject, body }) => {
        const secs = timerRef.current.seconds();
        await api("PUT", `/api/drafts/${id}`, { subject, body, activeSeconds: secs });
        lastSavedSeconds.current = Math.max(lastSavedSeconds.current, secs);
        const updated = await api<Prospect>("GET", `/api/prospects/${prospect.id}`);
        const fresh = updated.drafts.find((one) => one.id === id);
        if (!fresh) return;
        setDrafts((prev) =>
          prev.map((one) =>
            one.id === id
              ? {
                  ...one,
                  versions: fresh.versions,
                  currentVersionId: fresh.currentVersionId,
                  protectedLines: fresh.protectedLines,
                  activeSeconds: Math.max(one.activeSeconds, fresh.activeSeconds),
                }
              : one,
          ),
        );
      },
      setSaved,
    ),
  );

  // Sync timer when switching to a different saved draft.
  useEffect(() => {
    const initial = draft?.activeSeconds ?? 0;
    timerRef.current = createActiveTimer(initial);
    lastSavedSeconds.current = initial;
    setActiveSeconds(initial);
    setSelection(null);
    setReplaceUserText(false);
  }, [draft?.id]);

  // Tick displayed active time once a second while active, and pause when hidden/blurred.
  useEffect(() => {
    const id = setInterval(() => {
      const secs = timerRef.current.seconds();
      setActiveSeconds((prev) => (prev === secs ? prev : secs));
    }, 1000);
    const onHide = () => {
      timerRef.current.pause();
      void flushTime();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") onHide();
    };
    window.addEventListener("blur", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(id);
      window.removeEventListener("blur", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
      timerRef.current.pause();
      void flushTime();
    };
  }, [flushTime]);

  // Leaving stops the writing, and keeps the last words typed.
  useEffect(
    () => () => {
      request.current?.abort();
      void autosave.flush();
    },
    [autosave],
  );

  const noteActivity = useCallback(() => {
    timerRef.current.activity();
  }, []);

  const refreshProspect = useCallback(async () => {
    const updated = await api<Prospect>("GET", `/api/prospects/${prospect.id}`);
    setDrafts(updated.drafts);
    const current = updated.drafts.find((one) => one.channel === channel);
    if (current) {
      lastSavedSeconds.current = Math.max(lastSavedSeconds.current, current.activeSeconds);
    }
    return updated.drafts;
  }, [prospect.id, channel]);

  function open(next: Channel) {
    timerRef.current.pause();
    void flushTime();
    void autosave.flush();
    setChannel(next);
    setSelection(null);
    setInstruction("");
    setReplaceUserText(false);
    setMessage("");
    setError("");
    setAiError(null);
  }

  function edit(change: Partial<DraftText>) {
    if (!draft) return;
    noteActivity();
    following.current = false;
    setSelection(null);
    const latestAi = [...draft.versions].reverse().find((v) => v.author === "ai");
    const nextBody = change.body ?? draft.body;
    const nextProtected = findProtectedLines(nextBody, latestAi?.body ?? "", draft.protectedLines);
    const next: Draft = { ...draft, ...change, edited: true, protectedLines: nextProtected };
    setDrafts((prev) => prev.map((one) => (one.id === next.id ? next : one)));
    setMessage("");
    autosave.change(next);
  }

  function updateSelection() {
    const el = bodyField.current;
    if (!el || liveRef.current !== null || !draft) return;
    const { selectionStart: start, selectionEnd: end } = el;
    if (start !== null && end !== null && end > start) {
      const picked = draft.body.slice(start, end);
      if (picked.trim()) {
        noteActivity();
        setSelection({ start, end, text: picked });
        return;
      }
    }
    setSelection(null);
  }

  async function runStream(
    url: string,
    payload: Record<string, unknown>,
    onText: (accumulated: string) => DraftText,
  ) {
    const controller = new AbortController();
    request.current = controller;
    setMessage("");
    setError("");
    setAiError(null);
    onWriting(true);
    following.current = true;
    noteActivity();

    const task = (async () => {
      try {
        await autosave.flush();
        let accumulated = "";
        let attempts = 0;
        for (;;) {
          let busyRetry = false;
          for await (const event of streamEvents(url, payload, controller.signal)) {
            if (event.type === "text") {
              accumulated += event.text;
              setLive(onText(accumulated));
              noteActivity();
            } else if (event.type === "error") {
              // Brief retry if an immediate redirect arrived a few ms before the previous stream finished cancelling.
              if (attempts === 0 && event.message.includes("still writing")) {
                busyRetry = true;
                attempts++;
                await new Promise((done) => setTimeout(done, 70));
                break;
              }
              setAiError(event);
            } else {
              await refreshProspect();
              setSaved("saved");
              setSelection(null);
              setReplaceUserText(false);
            }
          }
          if (!busyRetry || controller.signal.aborted) break;
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError((cause as Error).message);
      } finally {
        if (request.current === controller) {
          request.current = null;
          setLive(null);
          onWriting(false);
        }
      }
    })();

    inFlight.current = task;
    await task;
  }

  async function writeFresh() {
    if (draft?.edited && !replaceUserText && !window.confirm("Write it again? This replaces your edits.")) return;
    lastRetry.current = writeFresh;
    setLive({ subject: "", body: "" });
    await runStream(`/api/prospects/${prospect.id}/drafts`, { channel, mode: "fresh" }, (reply) =>
      splitDraft(channel, reply),
    );
  }

  /** Stops an active stream, keeping whatever text has arrived so far. */
  const stopWriting = useCallback(async () => {
    const partial = liveRef.current;
    const controller = request.current;
    if (!controller) return;
    const hasPartial = partial !== null && (partial.body.trim() !== "" || partial.subject.trim() !== "");
    controller.abort();
    await inFlight.current;

    if (!hasPartial) {
      setMessage("");
      return;
    }

    try {
      const savedPartial = await api<Draft>("POST", `/api/prospects/${prospect.id}/drafts/partial`, {
        channel,
        subject: partial.subject,
        body: partial.body,
        instruction: "Stopped early",
      });
      setDrafts((prev) => {
        const exists = prev.some((one) => one.id === savedPartial.id);
        return exists ? prev.map((one) => (one.id === savedPartial.id ? savedPartial : one)) : [savedPartial, ...prev];
      });
      setSaved("saved");
      setMessage("Stopped and kept the text so far. Edit it or say how to continue.");
      instructionField.current?.focus();
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, [prospect.id, channel]);

  /** Applies an instruction: stops+continues if streaming, rewrites selection if selected, else rewrites draft. */
  async function applyInstruction(rawInstruction: string, label = "") {
    const text = rawInstruction.trim();
    if (!text) return;
    noteActivity();

    // 1. Mid-stream redirect: stop current stream and continue from the partial text in one flow.
    if (liveRef.current !== null && request.current) {
      const soFar = liveRef.current;
      request.current.abort();
      await inFlight.current;
      setInstruction("");
      const action = async () => {
        setLive(soFar);
        await runStream(
          `/api/prospects/${prospect.id}/drafts`,
          {
            channel,
            mode: "continue",
            instruction: text,
            label: label || text,
            current: soFar,
          },
          (reply) => splitDraft(channel, reply),
        );
      };
      lastRetry.current = action;
      await action();
      return;
    }

    if (!draft) return;

    // 2. Selection-only rewrite: replace only the selected range, keeping all other text identical.
    if (selection) {
      const picked = selection;
      const baseSubject = draft.subject;
      const baseBody = draft.body;
      setInstruction("");
      const action = async () => {
        setLive({ subject: baseSubject, body: baseBody });
        await runStream(
          `/api/drafts/${draft.id}/rewrite-selection`,
          {
            start: picked.start,
            end: picked.end,
            instruction: text,
            label: label ? `Selection: ${label}` : `Selection: ${text}`,
            subject: baseSubject,
            body: baseBody,
          },
          (replacement) => ({
            subject: baseSubject,
            body: replaceSelection(baseBody, picked, replacement),
          }),
        );
      };
      lastRetry.current = action;
      await action();
      return;
    }

    // 3. Full rewrite: protects user-typed lines unless user opted to replace them.
    const currentSnapshot: DraftText = { subject: draft.subject, body: draft.body };
    const shouldReplace = replaceUserText;
    setInstruction("");
    const action = async () => {
      setLive({ subject: "", body: "" });
      await runStream(
        `/api/prospects/${prospect.id}/drafts`,
        {
          channel,
          mode: "rewrite",
          instruction: text,
          label: label || text,
          current: currentSnapshot,
          replaceUserText: shouldReplace,
        },
        (reply) => splitDraft(channel, reply),
      );
    };
    lastRetry.current = action;
    await action();
  }

  async function restoreVersion(version: DraftVersion) {
    if (!draft || live !== null) return;
    noteActivity();
    setError("");
    try {
      await autosave.flush();
      const restored = await api<Draft>("POST", `/api/drafts/${draft.id}/versions/${version.id}/restore`);
      setDrafts((prev) => prev.map((one) => (one.id === restored.id ? restored : one)));
      setSelection(null);
      setSaved("saved");
      setMessage(version.instruction ? `Restored: ${version.instruction}` : "Restored earlier version.");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  const copy = useCallback(
    async (text: string, what: string) => {
      setError("");
      try {
        await autosave.flush();
        await flushTime();
        await (agent ? agent.copy(text) : navigator.clipboard.writeText(text));
        setMessage(`${what} copied. Paste it where you want it.`);
      } catch {
        setError("Couldn't copy it. Select the text and copy it yourself.");
      }
    },
    [autosave, flushTime],
  );

  // Keyboard shortcuts inside the floating window: Cmd/Ctrl+Return copies; Cmd/Ctrl+. stops writing.
  const body = live ? "" : (draft?.body ?? "");
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!section.current?.offsetParent) return;
      if ((event.metaKey || event.ctrlKey) && event.key === "." && liveRef.current !== null) {
        event.preventDefault();
        void stopWriting();
        return;
      }
      if (body.trim() && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void copy(body, "Message");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [body, copy, stopWriting]);

  const started = live !== null && (live.subject !== "" || live.body !== "");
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

  const versions = draft?.versions ?? [];
  const currentIdx = draft ? versions.findIndex((v) => v.id === draft.currentVersionId) : -1;
  const previousVersion = currentIdx > 0 ? versions[currentIdx - 1] : versions.length > 1 && currentIdx === -1 ? versions.at(-2) : undefined;
  const hasProtectedEdits = (draft?.protectedLines.length ?? 0) > 0;

  function onInstructionSubmit(event: FormEvent) {
    event.preventDefault();
    void applyInstruction(instruction);
  }

  return (
    <section ref={section} className="drafting" onKeyDown={noteActivity} onPointerDown={noteActivity}>
      <h3>Your message</h3>
      <div className="channels" role="group" aria-label="Where you'll send it">
        {CHANNELS.map((one) => (
          <button key={one} type="button" aria-pressed={one === channel} disabled={live !== null} onClick={() => open(one)}>
            {one === "linkedin_note" ? "LinkedIn note" : CHANNEL_LABELS[one]}
          </button>
        ))}
      </div>
      {channel === "linkedin_note" && !live && <NoteLimit limit={setup.noteLimit} onSaved={onConnected} />}

      {aiError && (
        <AiErrorNotice error={aiError} onConnected={onConnected} onRetry={() => void (lastRetry.current ?? writeFresh)()} />
      )}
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
            ref={bodyField}
            id="draft-body"
            aria-label="Message"
            rows={channel === "linkedin_note" ? 4 : 8}
            value={shown.body}
            readOnly={live !== null}
            maxLength={MAX_BODY_LENGTH}
            onChange={(event) => edit({ body: event.target.value })}
            onSelect={updateSelection}
            onKeyUp={updateSelection}
          />
        </div>
      )}

      {/* Controls shown during or after writing so you can stop, redirect, or refine in one flow. */}
      {(live !== null || draft !== undefined) && (
        <div className="steer">
          {live !== null && (
            <div className="actions">
              {started && (
                <span role="status" className="note">
                  Writing…
                </span>
              )}
              <button type="button" className="quiet" onClick={() => void stopWriting()}>
                {started ? "Stop" : "Cancel"}
              </button>
              {started && (
                <span className="note">
                  <kbd>{STOP_KEYS}</kbd> keeps what's written so far
                </span>
              )}
            </div>
          )}

          {selection && live === null && (
            <p className="note selection-pill" role="status">
              Rewriting only selected text: “{selection.text.trim().slice(0, 60)}
              {selection.text.trim().length > 60 ? "…" : ""}”{" "}
              <button type="button" className="quiet link" onClick={() => setSelection(null)}>
                Clear
              </button>
            </p>
          )}

          <form className="instruct-form" onSubmit={onInstructionSubmit}>
            <input
              ref={instructionField}
              id="draft-instruction"
              aria-label={selection ? "How to rewrite the selected text" : "Direction for this draft"}
              placeholder={
                selection
                  ? "How should I rewrite the selected part?"
                  : live !== null
                    ? "Redirect while writing (e.g. mention the robotics project instead)"
                    : "Ask for a change (e.g. mention the robotics project instead)"
              }
              maxLength={MAX_INSTRUCTION_LENGTH}
              disabled={offline}
              value={instruction}
              onChange={(event) => {
                noteActivity();
                setInstruction(event.target.value);
              }}
            />
            <button type="submit" disabled={!instruction.trim() || offline}>
              {live !== null ? "Redirect" : selection ? "Rewrite part" : "Apply"}
            </button>
          </form>

          <div className="quick-actions" role="group" aria-label="Quick changes">
            {QUICK_REWRITES.map((quick) => (
              <button
                key={quick.label}
                type="button"
                disabled={offline}
                onClick={() => void applyInstruction(quick.instruction, quick.label)}
              >
                {quick.label}
              </button>
            ))}
          </div>

          {live === null && hasProtectedEdits && !selection && (
            <label className="protect-toggle note">
              <input
                type="checkbox"
                checked={replaceUserText}
                onChange={(event) => setReplaceUserText(event.target.checked)}
              />
              <span>
                {replaceUserText
                  ? "Allow full rewrites to replace your typed edits"
                  : "Your typed lines are kept during full rewrites (check to replace them)"}
              </span>
            </label>
          )}
        </div>
      )}

      {live === null && draft ? (
        <>
          <p role="status" className="note">
            {message ||
              `${measure(channel, draft.body, setup.noteLimit)} · ${formatActiveTime(activeSeconds)} active · ${SAVE_WORDS[saved]}`}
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
            {previousVersion && (
              <button type="button" className="quiet" onClick={() => void restoreVersion(previousVersion)}>
                Undo
              </button>
            )}
            {angleId !== undefined && (
              <button type="button" className="quiet" disabled={offline} onClick={() => void writeFresh()}>
                Write again
              </button>
            )}
          </div>
          <p className="note keys">
            <kbd>{COPY_KEYS}</kbd> copies it{agent && " and hides me, so you can paste"}
          </p>

          {versions.length > 1 && (
            <details className="history">
              <summary>History ({versions.length} versions)</summary>
              <ul className="versions">
                {[...versions].reverse().map((ver, reverseIdx) => {
                  const num = versions.length - reverseIdx;
                  const isCurrent = ver.id === draft.currentVersionId;
                  return (
                    <li key={ver.id} className="version-item">
                      <div className="version-head">
                        <strong>
                          v{num} · {ver.author === "ai" ? "Claude" : "You"}
                        </strong>
                        <span className="note">{ver.instruction || "First draft"}</span>
                        {isCurrent ? (
                          <span className="note push">Current</span>
                        ) : (
                          <button type="button" className="quiet push" onClick={() => void restoreVersion(ver)}>
                            Restore
                          </button>
                        )}
                      </div>
                      <p className="note version-preview">{ver.body.slice(0, 120)}{ver.body.length > 120 ? "…" : ""}</p>
                    </li>
                  );
                })}
              </ul>
            </details>
          )}
        </>
      ) : live === null && !setup.voiceReady ? (
        <>
          <p>I need to know how you write first.</p>
          <button type="button" className="primary" onClick={() => onOpenTab("voice")}>
            Set up my voice
          </button>
        </>
      ) : live === null && offline ? (
        !aiError && <ConnectClaude onConnected={() => void onConnected()} />
      ) : live === null ? (
        <>
          {!setup.aboutMe && (
            <p className="note">
              I don't know anything about you yet, so I can't say who you are.{" "}
              <button type="button" className="quiet link" onClick={() => onOpenTab("about")}>
                Add a few facts
              </button>
            </p>
          )}
          <button type="button" className="primary" onClick={() => void writeFresh()}>
            Write it
          </button>
        </>
      ) : null}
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
