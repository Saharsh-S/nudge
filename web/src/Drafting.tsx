import { useCallback, useEffect, useRef, useState } from "react";
import type { AiError } from "../../server/ai/events.ts";
import { CHANNEL_LABELS, CHANNELS, type Channel } from "../../server/channels.ts";
import {
  type FactClaim,
  runInstantChecks,
  type TextHighlight,
} from "../../server/draftChecks.ts";
import {
  type Draft,
  type DraftEvent,
  type DraftText,
  MAX_BODY_LENGTH,
  MAX_NOTE_LIMIT,
  MAX_SUBJECT_LENGTH,
  MIN_NOTE_LIMIT,
  type Selection,
} from "../../server/draftTypes.ts";
import type { Tab } from "../../server/nextStepTypes.ts";
import type { Prospect } from "../../server/prospectTypes.ts";
import type { Setup } from "../../server/routes/samples.ts";
import type { SentRecord } from "../../server/trialTypes.ts";
import { AiErrorNotice } from "./AiErrorNotice.tsx";
import { agent } from "./agent.ts";
import { api } from "./api.ts";
import { createAutosave, type SaveState } from "./autosave.ts";
import { Blob } from "./Blob.tsx";
import { ConnectClaude } from "./ConnectClaude.tsx";
import { DraftChecks, type FactCheckState } from "./DraftChecks.tsx";
import { type Change, History, Revise } from "./Revise.tsx";
import { SentFeedback } from "./SentFeedback.tsx";
import { streamEvents } from "./streamEvents.ts";
import { useActiveTime } from "./useActiveTime.ts";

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
  /** There is something here that a new person shouldn't interrupt. */
  onBusy: (busy: boolean) => void;
  onDifferentReason: () => void;
};
/** What to ask for. No `instruction` means write it afresh. */
type Request = Partial<Change> & { selection?: Selection };

/** Writes, edits and copies the messages for one person. */
export function Drafting({ prospect, angleId, setup, onConnected, onOpenTab, onBusy, onDifferentReason }: Props) {
  const [drafts, setDrafts] = useState(prospect.drafts);
  const [channel, setChannel] = useState<Channel>(prospect.drafts[0]?.channel ?? "email");
  const [live, setLive] = useState<DraftText | null>(null);
  const [saved, setSaved] = useState<SaveState>("saved");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [aiError, setAiError] = useState<AiError | null>(null);
  const section = useRef<HTMLElement>(null);
  const subjectInput = useRef<HTMLInputElement>(null);
  const bodyInput = useRef<HTMLTextAreaElement>(null);
  const instruction = useRef<HTMLInputElement>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [asking, setAsking] = useState(false);
  const [factCheck, setFactCheck] = useState<{ draftId: number; subject: string; body: string; state: FactCheckState } | null>(
    null,
  );
  const checkAbort = useRef<AbortController | null>(null);
  const autoChecked = useRef("");
  const last = useRef<Request>({});
  /** The writing in progress, and whether the user wants it to stop. */
  const running = useRef<Promise<void>>(Promise.resolve());
  const stopWanted = useRef(false);
  const [autosave] = useState(() =>
    createAutosave<Draft>(({ id, subject, body }) => api("PUT", `/api/drafts/${id}`, { subject, body }), setSaved),
  );
  const draft = drafts.find((one) => one.channel === channel);
  const base = draft?.versions.find(({ id }) => id === draft.versionId);
  const edited = draft !== undefined && (draft.subject !== base?.subject || draft.body !== base.body);
  const takeActiveSeconds = useActiveTime(section, draft?.id);
  const [askUsual, setAskUsual] = useState(false);
  const [markingSent, setMarkingSent] = useState(false);

  async function markSent() {
    if (!draft || !draft.body.trim()) return;
    setMarkingSent(true);
    setError("");
    try {
      await autosave.flush();
      const extraSeconds = takeActiveSeconds();
      const result = await api<SentRecord & { usualMinutes: number | null }>(
        "POST",
        `/api/drafts/${draft.id}/sent`,
        { subject: draft.subject, body: draft.body, extraSeconds },
      );
      const { usualMinutes, ...sent } = result;
      setDrafts((all) => all.map((one) => (one.id === draft.id ? { ...one, sent } : one)));
      setAskUsual(usualMinutes === null);
      setMessage("");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setMarkingSent(false);
    }
  }

  const stop = useCallback(() => {
    stopWanted.current = true;
    void api("POST", "/api/drafts/stop").catch(() => {});
  }, []);
  const writing = live !== null;
  const busy = useRef(writing);
  busy.current = writing;
  // Leaving stops the writing. The text so far and the last words typed are kept.
  useEffect(
    () => () => {
      checkAbort.current?.abort();
      if (busy.current) stop();
      void autosave.flush();
    },
    [autosave, stop],
  );
  useEffect(() => onBusy(writing || asking), [writing, asking]);

  const checkFactsNow = useCallback(
    async (draftId: number, snapshot: DraftText) => {
      checkAbort.current?.abort();
      const controller = new AbortController();
      checkAbort.current = controller;
      setFactCheck({ draftId, ...snapshot, state: { status: "checking" } });
      try {
        await autosave.flush();
        const reply = await api<{ type: "done"; claims: FactClaim[] } | AiError | undefined>(
          "POST",
          `/api/drafts/${draftId}/check`,
          snapshot,
          controller.signal,
        );
        if (controller.signal.aborted || !reply) return;
        if (reply.type === "error") {
          setFactCheck({ draftId, ...snapshot, state: { status: "error", error: reply } });
        } else {
          setFactCheck({ draftId, ...snapshot, state: { status: "checked", claims: reply.claims, outOfDate: false } });
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        setFactCheck({
          draftId,
          ...snapshot,
          state: { status: "error", error: { type: "error", code: "unknown", message: (cause as Error).message } },
        });
      }
    },
    [autosave],
  );

  const offline = agent !== undefined && !setup.connected;
  const readyToCopy = draft !== undefined && !writing && !base?.stopped && draft.body.trim() !== "" && !offline;

  // Automatically runs the fact check when a finished draft is ready to copy, once per saved version.
  useEffect(() => {
    if (!readyToCopy || !draft || edited) return;
    const key = `${draft.id}:${draft.versionId}`;
    if (autoChecked.current === key) return;
    autoChecked.current = key;
    void checkFactsNow(draft.id, { subject: draft.subject, body: draft.body });
  }, [readyToCopy, draft, edited, checkFactsNow]);

  function open(next: Channel) {
    checkAbort.current?.abort();
    void autosave.flush();
    setChannel(next);
    setSelection(null);
    setMessage("");
    setError("");
    setAiError(null);
  }

  function edit(change: Partial<DraftText>) {
    if (!draft) return;
    following.current = false;
    const next = { ...draft, ...change };
    setDrafts(drafts.map((one) => (one.id === next.id ? next : one)));
    setMessage("");
    setSelection(null);
    autosave.change(next);
  }

  function highlightText(hl: TextHighlight) {
    if (!draft || writing) return;
    if (hl.field === "subject") {
      subjectInput.current?.focus();
      subjectInput.current?.setSelectionRange(hl.start, hl.end);
      return;
    }
    const el = bodyInput.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(hl.start, hl.end);
    const text = draft.body.slice(hl.start, hl.end).trim();
    if (text) setSelection({ start: hl.start, end: hl.end, text });
  }

  function fixIssue(fixInstruction: string, hl?: TextHighlight, wholeBody = false) {
    if (!draft || writing) return;
    if (wholeBody && draft.body.trim()) {
      const whole = { start: 0, end: draft.body.length, text: draft.body.trim() };
      void write({ instruction: fixInstruction, keep: false, selection: whole });
      return;
    }
    if (hl && hl.field === "body") {
      const text = draft.body.slice(hl.start, hl.end).trim();
      if (text) {
        highlightText(hl);
        void write({ instruction: fixInstruction, keep: true, selection: { start: hl.start, end: hl.end, text } });
        return;
      }
    }
    void write({ instruction: fixInstruction, keep: true });
  }

  /** Starts writing. If something is already being written, stops it first and carries on from there. */
  async function write(request: Request = {}) {
    checkAbort.current?.abort();
    if (writing) {
      stop();
      await running.current;
    }
    last.current = request;
    running.current = run(request);
  }

  async function run(request: Request) {
    stopWanted.current = false;
    setLive({ subject: "", body: "" });
    setMessage("");
    setError("");
    setAiError(null);
    following.current = true;
    try {
      await autosave.flush();
      const url = `/api/prospects/${prospect.id}/drafts`;
      for await (const event of streamEvents<DraftEvent>(url, { channel, ...request }, new AbortController().signal)) {
        if (event.type === "draft") {
          setLive(event);
          // Asked to stop before the writing had started.
          if (stopWanted.current) stop();
        } else if (event.type === "error") setAiError(event);
        else {
          setDrafts((await api<Prospect>("GET", `/api/prospects/${prospect.id}`)).drafts);
          setSelection(null);
          setSaved("saved");
        }
      }
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLive(null);
    }
  }
  // Ready for "not that, do this instead" without reaching for the mouse.
  useEffect(() => {
    if (writing) instruction.current?.focus({ preventScroll: true });
  }, [writing]);

  async function restore(versionId: number) {
    if (!draft) return;
    setError("");
    setSelection(null);
    try {
      await autosave.flush();
      const next = await api<Draft>("POST", `/api/drafts/${draft.id}/restore`, { versionId });
      setDrafts((all) => all.map((one) => (one.id === next.id ? next : one)));
      setMessage("");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }
  /** Drops unsaved-as-a-version edits first, then goes back one version at a time. */
  const previous = edited ? base?.id : draft?.versions.findLast(({ id }) => id < draft.versionId)?.id;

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
    const onKey = (event: KeyboardEvent) => {
      // Other tabs stay loaded but hidden.
      if (!(event.metaKey || event.ctrlKey) || !section.current?.offsetParent) return;
      if (event.key === "Enter" && body.trim()) void copy(body, "Message");
      else if (event.key === "." && writing) stop();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [body, copy, writing, stop]);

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
  const instantIssues =
    draft && !writing
      ? runInstantChecks({
          channel,
          draft,
          noteLimit: setup.noteLimit,
          personName: prospect.name,
          avoid: setup.avoid ?? [],
        })
      : [];
  const currentFacts: FactCheckState =
    !draft || !factCheck || factCheck.draftId !== draft.id
      ? { status: "idle" }
      : factCheck.state.status === "checked"
        ? {
            status: "checked",
            claims: factCheck.state.claims,
            outOfDate: factCheck.subject !== draft.subject || factCheck.body !== draft.body,
          }
        : factCheck.state;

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

      {aiError && <AiErrorNotice error={aiError} onConnected={onConnected} onRetry={() => void write(last.current)} />}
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
        <div className={draft && !writing ? "draft-layout" : undefined}>
          <div className="draft">
            {channel === "email" && (
              <input
                ref={subjectInput}
                aria-label="Subject"
                placeholder="Subject"
                value={shown.subject}
                readOnly={live !== null}
                maxLength={MAX_SUBJECT_LENGTH}
                onChange={(event) => edit({ subject: event.target.value })}
              />
            )}
            <textarea
              ref={bodyInput}
              id="draft-body"
              aria-label="Message"
              rows={channel === "linkedin_note" ? 4 : 8}
              value={shown.body}
              readOnly={live !== null}
              maxLength={MAX_BODY_LENGTH}
              onChange={(event) => edit({ body: event.target.value })}
              onSelect={({ currentTarget: { selectionStart: start, selectionEnd: end, value } }) => {
                const text = value.slice(start, end).trim();
                setSelection(text && !writing ? { start, end, text } : null);
              }}
            />
          </div>
          {draft && !writing && draft.body.trim() !== "" && (
            <DraftChecks
              issues={instantIssues}
              facts={currentFacts}
              offline={offline}
              writing={writing}
              onHighlight={highlightText}
              onFix={fixIssue}
              onCheckFacts={() => void checkFactsNow(draft.id, { subject: draft.subject, body: draft.body })}
              onConnected={onConnected}
            />
          )}
        </div>
      )}

      {(live || draft) && (
        <>
          {live ? (
            <div className="actions">
              <button type="button" onClick={stop}>
                Stop
              </button>
              <kbd>{STOP_KEYS}</kbd>
              {started && (
                <span role="status" className="note">
                  Writing…
                </span>
              )}
            </div>
          ) : (
            <div className="actions">
              <span role="status" className="note">
                {message || `${measure(channel, draft!.body, setup.noteLimit)} · ${SAVE_WORDS[saved]}`}
              </span>
              {previous !== undefined && (
                <button type="button" className="quiet push" onClick={() => void restore(previous)}>
                  {edited ? "Undo my edits" : "Undo"}
                </button>
              )}
            </div>
          )}
          {!offline && (
            <Revise
              draft={draft}
              writing={writing}
              selection={selection}
              input={instruction}
              onClearSelection={() => setSelection(null)}
              onTyping={setAsking}
              onChange={(change) => {
                // Redirecting a part rewrite is still about that part.
                const part = writing ? last.current.selection : selection;
                void write({ ...change, ...(part && { selection: part }) });
              }}
              onDifferentReason={onDifferentReason}
            />
          )}
        </>
      )}
      {live ? null : draft ? (
        <>
          {outdated && (
            <div className="card">
              <p>You've picked a different reason.</p>
              <button type="button" className="primary" disabled={offline} onClick={() => void write()}>
                Write it again
              </button>
            </div>
          )}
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
            <button
              type="button"
              disabled={!body.trim() || markingSent}
              onClick={() => void markSent()}
            >
              {markingSent ? "Saving…" : draft.sent ? "Update sent copy" : "Mark as sent"}
            </button>
            {angleId !== undefined && !outdated && (
              <button type="button" className="quiet" disabled={offline} onClick={() => void write()}>
                Write again
              </button>
            )}
          </div>
          <p className="note keys">
            <kbd>{COPY_KEYS}</kbd> copies it{agent && " and hides me, so you can paste"}
          </p>
          {draft.sent && (
            <SentFeedback
              key={draft.sent.eventId}
              sent={draft.sent}
              askUsualMinutes={askUsual}
              onUpdated={(sent) => setDrafts((all) => all.map((one) => (one.id === draft.id ? { ...one, sent } : one)))}
              onUsualSaved={() => setAskUsual(false)}
            />
          )}
          <History draft={draft} edited={edited} onRestore={(id) => void restore(id)} />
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
