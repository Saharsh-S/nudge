import { useCallback, useEffect, useRef, useState } from "react";
import type { AiError } from "../../server/ai/events.ts";
import { CHANNEL_LABELS, CHANNELS, type Channel } from "../../server/channels.ts";
import {
  type FactClaim,
  runInstantChecks,
  type TextHighlight,
} from "../../server/draftChecks.ts";
import {
  currentDraft,
  type Draft,
  type DraftEvent,
  type DraftKind,
  type DraftText,
  KIND_LABELS,
  MAX_BODY_LENGTH,
  MAX_NOTE_LIMIT,
  MAX_SUBJECT_LENGTH,
  MIN_NOTE_LIMIT,
  type Selection,
} from "../../server/draftTypes.ts";
import {
  buildGmailComposeUrl,
  type LinkedinNoteUsage,
  MAX_LINKEDIN_MONTHLY_LIMIT,
  MIN_LINKEDIN_MONTHLY_LIMIT,
} from "../../server/handoff.ts";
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
import { COPY_KEYS, SENT_KEYS, STOP_KEYS } from "./keys.ts";
import { type Change, History, Revise } from "./Revise.tsx";
import { SentFeedback } from "./SentFeedback.tsx";
import { streamEvents } from "./streamEvents.ts";
import { useActiveTime } from "./useActiveTime.ts";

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
  onEmailSaved: (email: string) => void;
  onDifferentReason?: () => void;
  /** Anything but a first message is written from the Tracker. */
  kind?: DraftKind;
  /** What this person already got, so a follow-up can be compared with it. */
  alreadySent?: DraftText[];
  startChannel?: Channel;
  onSent?: () => void;
  /** Shown in the daily queue, where the next key press should do something useful. */
  inQueue?: boolean;
  /** Starts writing straight away, because the user just picked the reason. */
  autoStart?: boolean;
};
const NO_MESSAGES: DraftText[] = [];
/** What to ask for. No `instruction` means write it afresh. */
type Request = Partial<Change> & { selection?: Selection };

/** Writes, edits and copies the messages for one person. */
export function Drafting({
  prospect,
  angleId,
  setup,
  onConnected,
  onOpenTab,
  onBusy,
  onEmailSaved,
  onDifferentReason,
  kind = "first",
  alreadySent = NO_MESSAGES,
  startChannel = "email",
  onSent,
  inQueue = false,
  autoStart = false,
}: Props) {
  const [drafts, setDrafts] = useState(prospect.drafts);
  const [channel, setChannel] = useState<Channel>(
    () => prospect.drafts.find((one) => currentDraft([one], one.channel, kind))?.channel ?? startChannel,
  );
  /** A later message stays on screen after it's sent, until this closes. */
  const [sentHere, setSentHere] = useState<number | null>(null);
  const [live, setLive] = useState<DraftText | null>(null);
  const [saved, setSaved] = useState<SaveState>("saved");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [aiError, setAiError] = useState<AiError | null>(null);
  const [recipientEmail, setRecipientEmail] = useState(prospect.email);
  const [emailError, setEmailError] = useState("");
  const [fallbackGmailUrl, setFallbackGmailUrl] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [linkedinNotes, setLinkedinNotes] = useState<LinkedinNoteUsage | null>(null);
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
  const draft =
    drafts.find((one) => one.id === sentHere && one.channel === channel) ?? currentDraft(drafts, channel, kind);
  const finished = kind !== "first" && draft?.sent != null;
  const base = draft?.versions.find(({ id }) => id === draft.versionId);
  const edited = draft !== undefined && (draft.subject !== base?.subject || draft.body !== base.body);
  const takeActiveSeconds = useActiveTime(section, draft?.id);
  const [askUsual, setAskUsual] = useState(false);
  const [markingSent, setMarkingSent] = useState(false);

  useEffect(() => {
    setRecipientEmail(prospect.email);
  }, [prospect.email]);

  const loadLinkedinNotes = useCallback(async () => {
    try {
      setLinkedinNotes(await api<LinkedinNoteUsage>("GET", "/api/linkedin-notes"));
    } catch {
      // Non-blocking.
    }
  }, []);

  useEffect(() => {
    void loadLinkedinNotes();
  }, [loadLinkedinNotes]);

  async function saveRecipientEmail(value = recipientEmail): Promise<boolean> {
    const clean = value.trim();
    if (clean === prospect.email) {
      setEmailError("");
      return true;
    }
    try {
      await api("PUT", `/api/prospects/${prospect.id}/email`, { email: clean });
      setEmailError("");
      setRecipientEmail(clean);
      onEmailSaved(clean);
      return true;
    } catch (cause) {
      setEmailError((cause as Error).message);
      return false;
    }
  }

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
      setDrafts((all) =>
        all.map((one) =>
          one.id === draft.id ? { ...one, sent, handedOffAt: null, handedOffVia: "" } : one,
        ),
      );
      setSentHere(draft.id);
      onSent?.();
      setAskUsual(usualMinutes === null);
      setConfirmDiscard(false);
      setFallbackGmailUrl("");
      setMessage("");
      if (draft.channel === "linkedin_note") void loadLinkedinNotes();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setMarkingSent(false);
    }
  }

  async function openInGmail() {
    if (!draft || !draft.body.trim()) return;
    setError("");
    setFallbackGmailUrl("");
    setConfirmDiscard(false);

    const emailOk = await saveRecipientEmail(recipientEmail);
    if (!emailOk) return;

    await autosave.flush();
    const { url, tooLong } = buildGmailComposeUrl({
      to: recipientEmail.trim(),
      subject: draft.subject,
      body: draft.body,
    });

    let copiedOk = false;
    try {
      await (agent ? agent.copyText(draft.body) : navigator.clipboard.writeText(draft.body));
      copiedOk = true;
    } catch {
      copiedOk = false;
    }

    let opened = false;
    try {
      opened = agent ? await agent.openExternal(url) : window.open(url, "_blank", "noopener,noreferrer") !== null;
    } catch {
      opened = false;
    }

    if (!opened) {
      setFallbackGmailUrl(url);
      setError(
        copiedOk
          ? "Couldn't open Gmail automatically. Your draft is safe and copied to your clipboard — use the link below or paste it into Gmail."
          : "Couldn't open Gmail automatically. Your draft is safe — use the link below or copy it yourself.",
      );
      return;
    }

    try {
      const updated = await api<Draft>("POST", `/api/drafts/${draft.id}/handoff`, { via: "gmail" });
      setDrafts((all) => all.map((one) => (one.id === updated.id ? updated : one)));
    } catch {
      // Even if recording the handoff state failed, the draft itself stays intact.
    }

    if (tooLong) {
      setMessage(
        copiedOk
          ? "This message was too long for a Gmail link. Gmail opened with your message copied — paste it into the body."
          : "This message was too long for a Gmail link. Gmail opened — copy and paste the message into the body.",
      );
    } else {
      setMessage(copiedOk ? "Opened in Gmail and copied to your clipboard." : "Opened in Gmail.");
    }
  }

  async function copyForLinkedIn() {
    if (!draft || !draft.body.trim()) return;
    setError("");
    setConfirmDiscard(false);
    try {
      await autosave.flush();
      await (agent ? agent.copy(draft.body) : navigator.clipboard.writeText(draft.body));
    } catch {
      setError("Couldn't copy it. Select the text and copy it yourself.");
      return;
    }
    try {
      const updated = await api<Draft>("POST", `/api/drafts/${draft.id}/handoff`, { via: "linkedin" });
      setDrafts((all) => all.map((one) => (one.id === updated.id ? updated : one)));
    } catch {
      // Keep the draft intact even if handoff state save fails.
    }
    setMessage("Copied for LinkedIn. Paste it there yourself, then confirm below when you're back.");
  }

  async function dismissPendingHandoff() {
    if (!draft) return;
    setError("");
    setConfirmDiscard(false);
    try {
      const updated = await api<Draft>("POST", `/api/drafts/${draft.id}/handoff/dismiss`);
      setDrafts((all) => all.map((one) => (one.id === updated.id ? updated : one)));
      setMessage("Kept as a draft — nothing was marked sent.");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  async function discardCurrentDraft() {
    if (!draft) return;
    setError("");
    try {
      await api("DELETE", `/api/drafts/${draft.id}`);
      setDrafts((all) => all.filter((one) => one.id !== draft.id));
      setConfirmDiscard(false);
      setFallbackGmailUrl("");
      setMessage("Draft discarded.");
    } catch (cause) {
      setError((cause as Error).message);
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
  useEffect(() => {
    onBusy(writing || asking);
  }, [writing, asking]);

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
      for await (const event of streamEvents<DraftEvent>(url, { channel, kind, ...request }, new AbortController().signal)) {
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
  const canMarkSent = useRef(false);
  canMarkSent.current = body.trim() !== "" && !draft?.sent && !markingSent && !prospect.doNotContact;
  const markSentNow = useRef(markSent);
  markSentNow.current = markSent;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Other tabs stay loaded but hidden.
      if (!(event.metaKey || event.ctrlKey) || !section.current?.offsetParent) return;
      if (event.key === "Enter" && event.shiftKey) {
        // Held down or pressed twice, it must still count once.
        if (event.repeat || !canMarkSent.current) return;
        void markSentNow.current();
      } else if (event.key === "Enter" && body.trim()) void copy(body, "Message");
      else if (event.key === "." && writing) stop();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [body, copy, writing, stop]);

  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoStart || autoStarted.current || draft || offline || !setup.voiceReady) return;
    autoStarted.current = true;
    void write();
  });

  const started = live !== null && (live.subject !== "" || live.body !== "");
  // Keeps the message in view as it grows, until the user scrolls themselves.
  const following = useRef(false);
  useEffect(() => {
    const stop = () => (following.current = false);
    window.addEventListener("wheel", stop, { passive: true });
    return () => window.removeEventListener("wheel", stop);
  }, []);
  useEffect(() => {
    if (!following.current) return;
    section.current?.scrollIntoView({ block: "start" });
    // A long message in a small panel: the newest words matter more than the heading.
    const hidden = (bodyInput.current?.getBoundingClientRect().bottom ?? 0) + 12 - window.innerHeight;
    if (hidden > 0) window.scrollBy(0, hidden);
  }, [live, draft?.id]);

  const shown = live ?? draft;
  const outdated = kind === "first" && draft && angleId !== undefined && draft.angleId !== angleId;
  const instantIssues =
    draft && !writing
      ? runInstantChecks({
          channel,
          draft,
          noteLimit: setup.noteLimit,
          personName: prospect.name,
          avoid: setup.avoid ?? [],
          kind,
          alreadySent,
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
      <h3>{kind === "first" ? "Your message" : KIND_LABELS[kind]}</h3>
      <div className="channels" role="group" aria-label="Where you'll send it">
        {CHANNELS.filter((one) => kind === "first" || one !== "linkedin_note").map((one) => (
          <button key={one} type="button" aria-pressed={one === channel} disabled={live !== null} onClick={() => open(one)}>
            {one === "linkedin_note" ? "LinkedIn note" : CHANNEL_LABELS[one]}
          </button>
        ))}
      </div>
      {channel === "linkedin_note" && !live && (
        <div className="note-limits">
          <NoteLimit limit={setup.noteLimit} onSaved={onConnected} />
          {linkedinNotes && (
            <MonthlyLinkedinLimit usage={linkedinNotes} onUpdated={(next) => setLinkedinNotes(next)} />
          )}
        </div>
      )}

      {aiError && <AiErrorNotice error={aiError} onConnected={onConnected} onRetry={() => void write(last.current)} />}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {fallbackGmailUrl && (
        <p className="note">
          <a href={fallbackGmailUrl} target="_blank" rel="noopener noreferrer">
            Open Gmail compose in a new tab
          </a>
        </p>
      )}

      {live && !started && (
        <p role="status" className="starting">
          <Blob size={36} thinking /> Finding your words…
        </p>
      )}
      {shown && (!live || started) && (
        <div className={draft && !writing && !finished ? "draft-layout" : undefined}>
          <div className="draft">
            {channel === "email" && (
              <>
                <input
                  type="email"
                  aria-label="Recipient email (optional)"
                  placeholder="Recipient email (optional)"
                  value={recipientEmail}
                  readOnly={live !== null}
                  maxLength={320}
                  onChange={(event) => {
                    setRecipientEmail(event.target.value);
                    setEmailError("");
                  }}
                  onBlur={() => void saveRecipientEmail(recipientEmail)}
                />
                {emailError && (
                  <p role="alert" className="error-text">
                    {emailError}
                  </p>
                )}
                <input
                  ref={subjectInput}
                  aria-label="Subject"
                  placeholder="Subject"
                  value={shown.subject}
                  readOnly={live !== null}
                  maxLength={MAX_SUBJECT_LENGTH}
                  onChange={(event) => edit({ subject: event.target.value })}
                />
              </>
            )}
            <textarea
              ref={bodyInput}
              id={inQueue ? "draft-body-queue" : kind === "first" ? "draft-body" : `draft-body-${kind}`}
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
          {draft && !writing && !finished && draft.body.trim() !== "" && (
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
          {!offline && !prospect.doNotContact && !finished && (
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
      {live ? null : prospect.doNotContact ? (
        <div className="card danger-card" role="status">
          <strong>Do not contact</strong>
          <p className="note">
            New drafts and send handoffs are blocked for this person. Turn off Do not contact on their Tracker page if
            you want to write to them.
          </p>
        </div>
      ) : draft ? (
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
            {channel === "email" ? (
              <>
                <button type="button" className="primary" disabled={!body.trim()} onClick={() => void openInGmail()}>
                  Open in Gmail
                </button>
                <button type="button" disabled={!body.trim()} onClick={() => void copy(body, "Message")}>
                  Copy message
                </button>
                <button
                  type="button"
                  disabled={!draft.subject.trim()}
                  onClick={() => void copy(draft.subject.trim(), "Subject")}
                >
                  Copy subject
                </button>
              </>
            ) : (
              <button type="button" className="primary" disabled={!body.trim()} onClick={() => void copyForLinkedIn()}>
                Copy for LinkedIn
              </button>
            )}
            {!draft.handedOffAt && (
              <button
                type="button"
                disabled={!body.trim() || markingSent}
                onClick={() => void markSent()}
              >
                {markingSent ? "Saving…" : draft.sent ? "Update sent copy" : "Mark as sent"}
              </button>
            )}
            {(angleId !== undefined || kind !== "first") && !outdated && !finished && (
              <button type="button" className="quiet" disabled={offline} onClick={() => void write()}>
                Write again
              </button>
            )}
          </div>
          <p className="note keys">
            <kbd>{COPY_KEYS}</kbd> copies it{agent && " and hides me, so you can paste"}
            {!draft.sent && (
              <>
                {" · "}
                <kbd>{SENT_KEYS}</kbd> marks it as sent
              </>
            )}
          </p>
          {draft.handedOffAt && (
            <div className="card handoff-prompt" role="region" aria-label="Confirm whether you sent this message">
              <strong>Did you send it?</strong>
              <p className="note">
                {channel === "linkedin_note"
                  ? "Confirm only if you actually sent it. It only counts toward this month's LinkedIn notes after you say Yes."
                  : "Confirm only if you actually sent it. Nothing is marked sent until you say Yes."}
              </p>
              <div className="actions">
                <button
                  type="button"
                  className="primary"
                  disabled={!body.trim() || markingSent}
                  onClick={() => void markSent()}
                >
                  {markingSent ? "Saving…" : "Yes"}
                </button>
                <button type="button" disabled={markingSent} onClick={() => void dismissPendingHandoff()}>
                  Not yet
                </button>
                <button
                  type="button"
                  className="quiet"
                  disabled={markingSent}
                  onClick={() => setConfirmDiscard((current) => !current)}
                >
                  Discard
                </button>
              </div>
              {confirmDiscard && (
                <div className="confirm-box">
                  <p>Discard this draft? Nothing will be marked as sent.</p>
                  <div className="actions">
                    <button type="button" className="danger" onClick={() => void discardCurrentDraft()}>
                      Yes, discard draft
                    </button>
                    <button type="button" onClick={() => setConfirmDiscard(false)}>
                      Keep draft
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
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
          <button type="button" className="primary" autoFocus={inQueue} onClick={() => void write()}>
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
        Up to{" "}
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

function MonthlyLinkedinLimit({
  usage,
  onUpdated,
}: {
  usage: LinkedinNoteUsage;
  onUpdated: (next: LinkedinNoteUsage) => void;
}) {
  const [value, setValue] = useState(String(usage.limit));
  const [error, setError] = useState("");

  useEffect(() => {
    setValue(String(usage.limit));
  }, [usage.limit]);

  async function save() {
    const parsed = Number(value);
    if (parsed === usage.limit) return setError("");
    try {
      const next = await api<LinkedinNoteUsage>("PUT", "/api/linkedin-notes/limit", { limit: parsed });
      setError("");
      onUpdated(next);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  const reached = usage.limit > 0 && usage.used >= usage.limit;

  return (
    <>
      <p className="note">
        Personalized LinkedIn notes this month: <strong>{usage.used}</strong> of{" "}
        <input
          className="limit"
          type="number"
          aria-label="Monthly personalized LinkedIn note limit"
          min={MIN_LINKEDIN_MONTHLY_LIMIT}
          max={MAX_LINKEDIN_MONTHLY_LIMIT}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onBlur={() => void save()}
        />{" "}
        (resets each month).
      </p>
      {reached && (
        <p role="status" className="note limit-warn">
          You&apos;ve reached your monthly limit of {usage.limit}. Consider Email or a LinkedIn message instead.
        </p>
      )}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </>
  );
}
