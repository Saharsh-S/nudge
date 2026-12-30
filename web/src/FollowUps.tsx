import { useState } from "react";
import type { DraftKind } from "../../server/draftTypes.ts";
import {
  addBusinessDays,
  type FollowUp,
  type FollowUpSettings,
  HIGHEST_MAX_FOLLOW_UPS,
  localDate,
  MAX_NOTE_TEXT_LENGTH,
  MAX_WAIT_DAYS,
  type NoteKind,
} from "../../server/followUpTypes.ts";
import type { Tab } from "../../server/nextStepTypes.ts";
import type { Setup } from "../../server/routes/samples.ts";
import type { TrackerDetail } from "../../server/trackerTypes.ts";
import { confirmed } from "./agent.ts";
import { api } from "./api.ts";
import { Drafting } from "./Drafting.tsx";

/** Shows a YYYY-MM-DD date, without shifting it to another time zone. */
const showDay = (day: string) =>
  new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

const times = (count: number) => `${count} ${count === 1 ? "follow-up" : "follow-ups"}`;

/** Everyone to follow up with now, at the top of the Tracker. */
export function DueList({
  due,
  settings,
  busy,
  onOpen,
  onMove,
  onClose,
  onSettings,
}: {
  due: FollowUp[];
  settings: FollowUpSettings;
  busy: boolean;
  onOpen: (id: number, compose: DraftKind | null) => void;
  onMove: (id: number, move: Move) => void;
  onClose: (id: number, name: string) => void;
  onSettings: (settings: FollowUpSettings) => void;
}) {
  return (
    <div className="follow-ups">
      {due.length > 0 && (
        <>
          <h3>Ready for a follow-up</h3>
          <ul className="tracker-list">
            {due.map((one) => (
              <li key={one.prospectId} className="card tracker-row">
                <button type="button" className="tracker-open" onClick={() => onOpen(one.prospectId, null)}>
                  <strong>{one.name || "Unnamed person"}</strong>
                  <span className="note">
                    {one.company && `${one.company} · `}Last message {showDay(one.lastSentOn)}
                  </span>
                </button>
                <Choices one={one} busy={busy} onDraft={() => onOpen(one.prospectId, "follow_up")} onMove={onMove} onClose={onClose} />
              </li>
            ))}
          </ul>
        </>
      )}
      <Settings key={`${settings.waitDays}-${settings.max}`} settings={settings} onSave={onSettings} />
    </div>
  );
}

export type Move = { snooze: string } | "skip" | "undo";

function Choices({
  one,
  busy,
  onDraft,
  onMove,
  onClose,
}: {
  one: FollowUp;
  busy: boolean;
  onDraft: () => void;
  onMove: (id: number, move: Move) => void;
  onClose: (id: number, name: string) => void;
}) {
  const [picking, setPicking] = useState(false);
  const today = localDate(new Date());
  const [until, setUntil] = useState(() => addBusinessDays(today, 3));
  const id = one.prospectId;
  return (
    <>
      {one.due && one.suggest === "close" && (
        <p className="note">
          {one.used > 0 ? `That's ${times(one.used)}. ` : ""}It's fine to leave it here. You can always reopen it.
        </p>
      )}
      <div className="tracker-row-actions">
        {one.suggest === "close" ? (
          <button type="button" disabled={busy} onClick={() => onClose(id, one.name)}>
            Close
          </button>
        ) : (
          <button type="button" className={one.due ? "primary" : ""} disabled={busy} onClick={onDraft}>
            Draft follow-up
          </button>
        )}
        <button type="button" className="quiet" aria-expanded={picking} disabled={busy} onClick={() => setPicking(!picking)}>
          {one.due ? "Snooze" : "Change date"}
        </button>
        {one.suggest === "follow_up" && (
          <button type="button" className="quiet" disabled={busy} onClick={() => onMove(id, "skip")}>
            Skip this one
          </button>
        )}
        {one.moved && (
          <button type="button" className="quiet" disabled={busy} onClick={() => onMove(id, "undo")}>
            {one.moved === "skip" ? "Undo skip" : "Undo date change"}
          </button>
        )}
      </div>
      {picking && (
        <form
          className="confirm-box date-row"
          onSubmit={(event) => {
            event.preventDefault();
            onMove(id, { snooze: until });
            setPicking(false);
          }}
        >
          <input
            type="date"
            aria-label="Follow up on"
            required
            min={today}
            value={until}
            onChange={(event) => setUntil(event.target.value)}
          />
          <button type="submit" disabled={busy || !until}>
            Save
          </button>
          <span className="note">Weekends move to Monday.</span>
        </form>
      )}
    </>
  );
}

function Settings({ settings, onSave }: { settings: FollowUpSettings; onSave: (settings: FollowUpSettings) => void }) {
  const [waitDays, setWaitDays] = useState(String(settings.waitDays));
  const [max, setMax] = useState(String(settings.max));
  const save = () => {
    const next = { waitDays: Number(waitDays), max: Number(max) };
    if (next.waitDays !== settings.waitDays || next.max !== settings.max) onSave(next);
  };
  return (
    <p className="note">
      Follow up after{" "}
      <input
        className="limit"
        type="number"
        aria-label="Business days to wait"
        min={1}
        max={MAX_WAIT_DAYS}
        value={waitDays}
        onChange={(event) => setWaitDays(event.target.value)}
        onBlur={save}
      />{" "}
      business days, up to{" "}
      <input
        className="limit"
        type="number"
        aria-label="Most follow-ups per person"
        min={0}
        max={HIGHEST_MAX_FOLLOW_UPS}
        value={max}
        onChange={(event) => setMax(event.target.value)}
        onBlur={save}
      />{" "}
      times.
    </p>
  );
}

type ConversationProps = {
  detail: TrackerDetail;
  setup: Setup;
  busy: boolean;
  /** What to start writing straight away, if anything. */
  compose: DraftKind | null;
  onMove: (id: number, move: Move) => void;
  onClose: (id: number, name: string) => void;
  onDetail: (detail: TrackerDetail) => void;
  /** Something was saved that the rest of the Tracker shows too. */
  onChanged: () => void;
  onConnected: () => Promise<void>;
  onOpenTab: (tab: Tab) => void;
};

/** What comes after the first message to one person: follow-ups, their replies and a thank-you. */
export function Conversation({
  detail,
  setup,
  busy,
  compose,
  onMove,
  onClose,
  onDetail,
  onChanged,
  onConnected,
  onOpenTab,
}: ConversationProps) {
  const [writing, setWriting] = useState<DraftKind | null>(compose);
  const [error, setError] = useState("");
  const { followUp, notes, doNotContact } = detail;
  const replies = notes.filter((note) => note.kind === "reply");
  const chats = notes.filter((note) => note.kind === "chat");
  // Nothing has happened yet, so there's nothing to answer.
  if (detail.events.length === 0 && notes.length === 0) return null;

  async function addNote(kind: NoteKind, text: string): Promise<boolean> {
    setError("");
    try {
      onDetail(await api<TrackerDetail>("POST", `/api/prospects/${detail.id}/notes`, { kind, text }));
      setWriting(kind === "reply" ? "reply" : "thank_you");
      onChanged();
      return true;
    } catch (cause) {
      setError((cause as Error).message);
      return false;
    }
  }

  async function removeNote(id: number, linked: boolean) {
    const also = linked ? " The stage change saved with it goes too." : "";
    if (!confirmed(`Remove this text?${also} This can't be undone.`)) return;
    setError("");
    try {
      const next = await api<TrackerDetail>("DELETE", `/api/notes/${id}`);
      const needed: NoteKind | null = writing === "reply" ? "reply" : writing === "thank_you" ? "chat" : null;
      if (needed && !next.notes.some((note) => note.kind === needed)) setWriting(null);
      onDetail(next);
      onChanged();
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  const saved = (list: typeof notes) =>
    list.map((note) => (
      <details key={note.id} className="saved-note">
        <summary>{note.text.slice(0, 80)}{note.text.length > 80 && "…"}</summary>
        <p className="saved-message">{note.text}</p>
        <button type="button" className="quiet" onClick={() => void removeNote(note.id, note.eventId !== null)}>
          Remove
        </button>
      </details>
    ));

  return (
    <>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {followUp && (
        <div className="card">
          <strong>
            {followUp.suggest === "close"
              ? "Time to let it rest?"
              : followUp.due
                ? "Ready for a follow-up"
                : `Follow up on ${showDay(followUp.dueOn)}`}
          </strong>
          <p className="note">
            Last message {showDay(followUp.lastSentOn)} · {followUp.used} of {times(followUp.max)} used
          </p>
          <Choices one={followUp} busy={busy} onDraft={() => setWriting("follow_up")} onMove={onMove} onClose={onClose} />
        </div>
      )}
      <div className="card">
        <strong>Their reply</strong>
        {saved(replies)}
        <NoteForm
          label="Their reply"
          placeholder="Paste what they wrote back."
          button="Save reply"
          onSave={(text) => addNote("reply", text)}
        />
        {replies.length > 0 && !doNotContact && writing !== "reply" && (
          <button type="button" onClick={() => setWriting("reply")}>
            Draft an answer
          </button>
        )}
      </div>
      <div className="card">
        <strong>After you've talked</strong>
        {saved(chats)}
        <NoteForm
          label="What you talked about"
          placeholder="What did you talk about? What helped? I'll use only what you type."
          button="Save chat notes"
          onSave={(text) => addNote("chat", text)}
        />
        {chats.length > 0 && !doNotContact && writing !== "thank_you" && (
          <button type="button" onClick={() => setWriting("thank_you")}>
            Draft a thank-you
          </button>
        )}
      </div>
      {writing && !doNotContact && (
        <Drafting
          key={writing}
          kind={writing}
          prospect={detail}
          angleId={undefined}
          alreadySent={detail.outreach}
          startChannel={detail.channel === "email" ? "email" : "linkedin_message"}
          setup={setup}
          onConnected={onConnected}
          onOpenTab={onOpenTab}
          onBusy={() => {}}
          onEmailSaved={(email) => onDetail({ ...detail, email })}
          onSent={onChanged}
        />
      )}
    </>
  );
}

export function NoteForm({
  label,
  placeholder,
  button,
  autoFocus = false,
  onSave,
}: {
  label: string;
  placeholder: string;
  button: string;
  autoFocus?: boolean;
  onSave: (text: string) => Promise<boolean>;
}) {
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setSaving(true);
        void onSave(text).then((saved) => {
          if (saved) setText("");
          setSaving(false);
        });
      }}
    >
      <textarea
        aria-label={label}
        autoFocus={autoFocus}
        placeholder={placeholder}
        rows={3}
        maxLength={MAX_NOTE_TEXT_LENGTH}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {text.trim() && (
        <button type="submit" disabled={saving}>
          {button}
        </button>
      )}
    </form>
  );
}
