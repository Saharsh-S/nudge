import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { Tab } from "../../server/nextStepTypes.ts";
import { MIN_SAMPLES } from "../../server/profileTypes.ts";
import { MAX_DAILY_GOAL, type Queue, type QueueItem, type QueueKind } from "../../server/queueTypes.ts";
import type { Setup } from "../../server/routes/samples.ts";
import { STAGE_LABELS, type TrackerDetail, type TrackerEvent } from "../../server/trackerTypes.ts";
import { agent } from "./agent.ts";
import { api } from "./api.ts";
import { Blob } from "./Blob.tsx";
import { Drafting } from "./Drafting.tsx";
import { NoteForm } from "./FollowUps.tsx";
import { held, NEXT_KEYS } from "./keys.ts";
import { OwnAngle } from "./Person.tsx";

const HEADINGS: Record<QueueKind, string> = {
  reply: "Replies to answer",
  follow_up: "Follow-ups",
  new: "New people",
};
const KINDS: QueueKind[] = ["reply", "follow_up", "new"];
const DOUBLE_TAP = 400;
const nameOf = ({ name, preview }: QueueItem) => name || preview || "Unnamed person";
const people = (count: number) => `${count} ${count === 1 ? "person" : "people"}`;

type Props = {
  active: boolean;
  setup: Setup;
  onConnected: () => Promise<void>;
  onOpenTab: (tab: Tab) => void;
  onOpenTracker: (id: number) => void;
  /** Opens text the user copied, or an empty page to paste into. */
  onAdd: (text: string) => void;
  /** Something about this person changed here. */
  onTouched: (id: number) => void;
};
type Undo = { label: string; run: () => Promise<unknown> };

/** The day's outreach, one person at a time. */
export function Today({ active, setup, onConnected, onOpenTab, onOpenTracker, onAdd, onTouched }: Props) {
  const [queue, setQueue] = useState<Queue | null>(null);
  const [current, setCurrent] = useState<QueueItem | null>(null);
  const [detail, setDetail] = useState<TrackerDetail | null>(null);
  /** Changes when the person is loaded again, so nothing on screen is out of date. */
  const [loaded, setLoaded] = useState(0);
  const [rechoosing, setRechoosing] = useState(false);
  /** The reason was picked just now, so the message can start. */
  const [picked, setPicked] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** Who has been shown since starting, so Next always moves on. */
  const seen = useRef(new Set<string>());
  const moving = useRef(false);
  const shownAt = useRef(0);
  const writing = useRef(false);
  const section = useRef<HTMLElement>(null);

  const refresh = useCallback(async (): Promise<Queue | null> => {
    try {
      const next = await api<Queue>("GET", "/api/queue");
      setQueue(next);
      return next;
    } catch (cause) {
      setError((cause as Error).message);
      return null;
    }
  }, []);

  const show = useCallback(async (item: QueueItem | null) => {
    let found: TrackerDetail | null = null;
    if (item) {
      seen.current.add(item.key);
      try {
        found = await api<TrackerDetail>("GET", `/api/tracker/${item.prospectId}`);
      } catch (cause) {
        setError((cause as Error).message);
        item = null;
      }
    }
    // All at once, so the last person stays until the next one is ready.
    setRechoosing(false);
    setPicked(false);
    setDetail(found);
    setLoaded((n) => n + 1);
    setCurrent(item);
    shownAt.current = Date.now();
    section.current?.scrollIntoView({ block: "start" });
  }, []);

  // Coming back to this page picks up anything changed on another one.
  const now = useRef(current);
  now.current = current;
  useEffect(() => {
    if (!active) return;
    void refresh();
    if (now.current && !writing.current) void show(now.current);
  }, [active, refresh, show]);
  useEffect(() => {
    const leaving = now.current;
    if (!active && leaving) onTouched(leaving.prospectId);
  }, [active, onTouched]);

  // Shows reasons as they're found.
  const finding = queue?.items.some(({ prep }) => prep === "pending") ?? false;
  useEffect(() => {
    if (!active || !finding || !setup.connected) return;
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [active, finding, setup.connected, refresh]);

  const next = useCallback(async () => {
    // Pressing it twice must not skip anyone.
    if (moving.current) return;
    moving.current = true;
    setError("");
    try {
      const leaving = now.current;
      const fresh = await refresh();
      if (!fresh) return;
      // Someone whose reasons aren't ready yet stays in the list for later.
      await show(fresh.items.find(({ key, prep }) => !seen.current.has(key) && prep !== "pending") ?? null);
      if (leaving) onTouched(leaving.prospectId);
    } finally {
      moving.current = false;
    }
  }, [refresh, show, onTouched]);

  function begin(item?: QueueItem) {
    seen.current = new Set();
    setUndo(null);
    setError("");
    if (item) void show(item);
    else void next();
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!section.current?.offsetParent || event.isComposing || event.repeat) return;
      if (held(event) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "j") {
        event.preventDefault();
        // A double tap must not pass someone who only just appeared.
        if (Date.now() - shownAt.current < DOUBLE_TAP) return;
        if (now.current) void next();
        else if (queue?.items.length) begin();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || !/^[1-9]$/.test(event.key)) return;
      const target = event.target as Element;
      if (target.closest("input, textarea, select")) return;
      section.current.querySelectorAll<HTMLButtonElement>(".angle")[Number(event.key) - 1]?.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** Does something that finishes this person for now, then moves on. */
  async function finish(label: string, action: () => Promise<() => Promise<unknown>>) {
    setBusy(true);
    setError("");
    try {
      const run = await action();
      setUndo({ label, run });
      await next();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const mark = (id: number, kind: "later" | "dismiss") => async () => {
    const { mark } = await api<{ mark: number }>("POST", `/api/queue/${id}/marks`, { kind });
    return () => api("DELETE", `/api/queue/marks/${mark}`);
  };
  const close = (id: number) => async () => {
    const { event } = await api<{ event: TrackerEvent }>("POST", `/api/tracker/${id}/events`, { kind: "closed" });
    return () => api("DELETE", `/api/tracker/events/${event.id}`);
  };
  const skip = (id: number) => async () => {
    await api("POST", `/api/follow-ups/${id}/skip`);
    return () => api("POST", `/api/follow-ups/${id}/undo`);
  };

  /** Saves a change to this person, then shows the result. */
  async function change(action: () => Promise<unknown>): Promise<boolean> {
    if (!current) return false;
    setError("");
    try {
      await action();
      setDetail(await api<TrackerDetail>("GET", `/api/tracker/${current.prospectId}`));
      void refresh();
      return true;
    } catch (cause) {
      setError((cause as Error).message);
      return false;
    }
  }

  const notices = (
    <>
      {undo && (
        <div role="status" className="card undo-banner">
          <span>{undo.label}.</span>
          <button
            type="button"
            onClick={() => {
              setUndo(null);
              void undo.run().then(refresh, (cause: Error) => setError(cause.message));
            }}
          >
            Undo
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </>
  );

  if (!queue) return <section ref={section}>{notices}</section>;

  if (current && detail) {
    const id = current.prospectId;
    const who = nameOf(current);
    const left = queue.items.filter(({ key }) => !seen.current.has(key)).length;
    const chosen = detail.angles.find((angle) => angle.chosen);
    const choosing = current.kind === "new" && (!chosen || rechoosing);
    const reply = detail.notes.find((note) => note.kind === "reply");
    const kind = current.kind === "new" ? "first" : current.kind;

    const drafting = (
      <Drafting
        key={`${current.key}-${loaded}-${kind === "first" ? chosen?.id : (reply?.id ?? "")}`}
        inQueue
        autoStart={picked}
        kind={kind}
        prospect={detail}
        angleId={kind === "first" ? chosen?.id : undefined}
        alreadySent={detail.outreach}
        startChannel={detail.channel === null || detail.channel === "email" ? "email" : "linkedin_message"}
        setup={setup}
        onConnected={onConnected}
        onOpenTab={onOpenTab}
        onBusy={(on) => {
          writing.current = on;
        }}
        onEmailSaved={(email) => setDetail((was) => was && { ...was, email })}
        onSent={() => void refresh()}
        {...(kind === "first" && { onDifferentReason: () => setRechoosing(true) })}
      />
    );
    let work: ReactNode;
    if (current.kind === "reply") {
      work = reply ? (
        <>
          <div className="card">
            <strong>They wrote</strong>
            <p className="saved-message">{reply.text}</p>
          </div>
          {drafting}
        </>
      ) : (
        <div className="card">
          <strong>What did they say?</strong>
          <NoteForm
            autoFocus
            label="Their reply"
            placeholder="Paste what they wrote back."
            button="Save reply"
            onSave={(text) => change(() => api("POST", `/api/prospects/${id}/notes`, { kind: "reply", text }))}
          />
        </div>
      );
    } else if (current.kind === "follow_up" && current.suggest === "close") {
      work = (
        <div className="card">
          <strong>Time to let it rest?</strong>
          <p className="note">You've followed up enough. You can always reopen it in the Tracker.</p>
          <button
            type="button"
            className="primary"
            autoFocus
            disabled={busy}
            onClick={() => void finish(`Closed ${who}`, close(id))}
          >
            Close
          </button>
        </div>
      );
    } else if (choosing) {
      work = (
        <>
          {current.prep === "failed" && detail.angles.length === 0 && (
            <div className="card" role="status">
              <p>I couldn't look for reasons. {current.problem}</p>
              <button
                type="button"
                onClick={() => void api("POST", `/api/queue/${id}/retry`).then(next, (cause: Error) => setError(cause.message))}
              >
                Try again in the background
              </button>
            </div>
          )}
          <h3>{detail.angles.length > 0 ? "Why reach out?" : "Nothing specific enough yet"}</h3>
          <div className="angles" role="group" aria-label="Reasons to reach out">
            {detail.angles.map((angle, index) => (
              <button
                key={angle.id}
                type="button"
                className="angle"
                autoFocus={index === 0}
                aria-pressed={angle.chosen}
                onClick={() =>
                  void change(() => api("POST", `/api/prospects/${id}/angles/${angle.id}/choose`)).then((ok) => {
                    if (!ok) return;
                    setPicked(true);
                    setRechoosing(false);
                  })
                }
              >
                <strong>
                  <kbd>{index + 1}</kbd> {angle.point}
                </strong>
                {angle.quote && <q>{angle.quote}</q>}
                <span className="note">{angle.origin === "user" ? "Your own reason" : angle.why}</span>
              </button>
            ))}
          </div>
          <OwnAngle
            onTyping={() => {}}
            onSave={async (point) => {
              const ok = await change(() => api("POST", `/api/prospects/${id}/angles`, { point }));
              if (ok) {
                setPicked(true);
                setRechoosing(false);
              }
              return ok;
            }}
          />
          <details className="saved-note">
            <summary>What you saved about them</summary>
            <p className="saved-message">{detail.sourceText}</p>
          </details>
        </>
      );
    } else {
      work = (
        <>
          {chosen && kind === "first" && (
            <p className="note">
              Your reason: {chosen.point}{" "}
              <button type="button" className="quiet link" onClick={() => setRechoosing(true)}>
                Change
              </button>
            </p>
          )}
          {drafting}
        </>
      );
    }

    return (
      <section ref={section} className="today">
        <div className="actions">
          <button type="button" className="quiet" onClick={() => void refresh().then(() => show(null))}>
            ← Today
          </button>
          <span className="note" role="status">
            {left === 0 ? "Last one" : `${left} more after this`}
          </span>
          <button type="button" className="push" onClick={() => void next()}>
            {left === 0 ? "Finish" : "Next"} <kbd>{NEXT_KEYS}</kbd>
          </button>
        </div>
        {notices}
        <p className="note queue-kind">{HEADINGS[current.kind]}</p>
        <h2>{detail.name || who}</h2>
        <p className="actions">
          <span className="note">{[detail.role, detail.company].filter(Boolean).join(" at ") || "Role not saved"}</span>
          <button type="button" className="quiet" onClick={() => onOpenTracker(id)}>
            History
          </button>
        </p>
        {current.kind === "new" && detail.duplicates.length > 0 && (
          <div className="card warning-card" role="status">
            <strong>You may already know them</strong>
            {detail.duplicates.map((other) => (
              <p key={other.id} className="note">
                {other.name || "Unnamed person"}
                {other.company && ` at ${other.company}`} ({STAGE_LABELS[other.stage]}
                {other.doNotContact ? " · Do not contact" : ""}).{" "}
                <button type="button" className="quiet link" onClick={() => onOpenTracker(other.id)}>
                  View in Tracker
                </button>
              </p>
            ))}
          </div>
        )}
        {work}
        <div className="actions footer">
          <button type="button" className="quiet" disabled={busy} onClick={() => void finish(`${who} can wait until tomorrow`, mark(id, "later"))}>
            Not today
          </button>
          {current.kind === "follow_up" && current.suggest === "follow_up" && (
            <button type="button" className="quiet" disabled={busy} onClick={() => void finish(`Skipped this follow-up to ${who}`, skip(id))}>
              Skip this one
            </button>
          )}
          {current.kind !== "follow_up" && (
            <button type="button" className="quiet" disabled={busy} onClick={() => void finish(`${who} is off your list`, mark(id, "dismiss"))}>
              {current.kind === "reply" ? "No answer needed" : "Take off the list"}
            </button>
          )}
        </div>
      </section>
    );
  }

  const add = (
    <AddSomeone
      primary={queue.items.length === 0}
      onAdd={onAdd}
      onEmpty={() => setError("Nothing is copied yet. Select some text about someone and copy it first.")}
    />
  );
  const progress = <Goal key={queue.goal} queue={queue} onSaved={setQueue} onError={setError} />;

  if (queue.items.length === 0 && !setup.voiceReady) {
    return (
      <section ref={section} className="empty">
        {notices}
        <Blob size={96} />
        <h2>First, how do you write?</h2>
        <p>Show me a few messages you've sent. After that, your day starts here.</p>
        <button type="button" className="primary" onClick={() => onOpenTab(setup.samples.length >= MIN_SAMPLES ? "voice" : "samples")}>
          Set up my voice
        </button>
      </section>
    );
  }
  if (queue.items.length === 0) {
    const metGoal = queue.sentToday >= queue.goal;
    const rest = metGoal || queue.sentToday > 0 || queue.putOff > 0;
    return (
      <section ref={section} className="empty">
        {notices}
        <Blob size={96} />
        <h2>{rest ? "Done for today" : "Nobody's waiting"}</h2>
        {metGoal && queue.waiting > 0 ? (
          <p>{people(queue.waiting)} saved for another day. Raise your goal if you'd like to keep going.</p>
        ) : metGoal ? (
          <p>That's your goal. Save a few people now, and I'll have reasons ready tomorrow.</p>
        ) : queue.putOff > 0 ? (
          <p>{people(queue.putOff)} will be back tomorrow. You can add someone new, or stop here.</p>
        ) : rest ? (
          <p>No one else is waiting. Save a few people now, and I'll have reasons ready tomorrow.</p>
        ) : (
          <p>
            Copy the text on someone's profile, open it here and press "Save for later". I'll find reasons to reach out,
            and they'll be waiting in this list.
          </p>
        )}
        {progress}
        {add}
      </section>
    );
  }

  const ready = queue.items.some(({ prep }) => prep !== "pending");
  return (
    <section ref={section} className="today">
      {notices}
      <h2>Today</h2>
      {progress}
      {ready ? (
        <p className="actions">
          <button type="button" className="primary" autoFocus={active} onClick={() => begin()}>
            Start
          </button>
          <kbd>{NEXT_KEYS}</kbd>
        </p>
      ) : (
        <p role="status">
          {setup.connected ? "I'm still looking for reasons. You can close this and come back." : "Connect me in the Agent tab, and I'll look for reasons."}
        </p>
      )}
      {KINDS.map((kind) => {
        const items = queue.items.filter((item) => item.kind === kind);
        return (
          items.length > 0 && (
            <div key={kind}>
              <h4>
                {HEADINGS[kind]} ({items.length})
              </h4>
              <ul className="recent">
                {items.map((item) => (
                  <li key={item.key}>
                    <button type="button" disabled={item.prep === "pending"} onClick={() => begin(item)}>
                      <strong>{nameOf(item)}</strong>
                      <span className="note">
                        {item.prep === "pending"
                          ? "Finding reasons…"
                          : item.prep === "failed"
                            ? "Couldn't find reasons"
                            : item.suggest === "close"
                              ? "Time to let it rest?"
                              : [item.role, item.company].filter(Boolean).join(" at ")}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )
        );
      })}
      {(queue.waiting > 0 || queue.putOff > 0) && (
        <p className="note">
          {[queue.waiting > 0 && `${people(queue.waiting)} saved for another day`, queue.putOff > 0 && `${people(queue.putOff)} put off until tomorrow`]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {add}
    </section>
  );
}

function AddSomeone({ primary, onAdd, onEmpty }: { primary: boolean; onAdd: (text: string) => void; onEmpty: () => void }) {
  return (
    <div className="actions add-someone">
      {agent && (
        <button
          type="button"
          className={primary ? "primary" : ""}
          onClick={() => void agent!.readCopied().then((text) => (text ? onAdd(text) : onEmpty()))}
        >
          Add who I copied
        </button>
      )}
      <button type="button" className={agent ? "quiet" : primary ? "primary" : ""} onClick={() => onAdd("")}>
        {agent ? "Paste it myself" : "Add someone"}
      </button>
    </div>
  );
}

function Goal({ queue, onSaved, onError }: { queue: Queue; onSaved: (queue: Queue) => void; onError: (message: string) => void }) {
  const [value, setValue] = useState(String(queue.goal));
  const save = () => {
    if (Number(value) === queue.goal) return;
    void api<Queue>("PUT", "/api/queue/goal", { goal: Number(value) }).then(onSaved, (cause: Error) => onError(cause.message));
  };
  return (
    <p className="note">
      {queue.sentToday} of{" "}
      <input
        className="limit"
        type="number"
        aria-label="New messages a day"
        min={1}
        max={MAX_DAILY_GOAL}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => event.key === "Enter" && save()}
      />{" "}
      new messages sent today
    </p>
  );
}
