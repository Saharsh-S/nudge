import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { AiError } from "../../server/ai/events.ts";
import type { Tab } from "../../server/nextStepTypes.ts";
import {
  MAX_POINT_LENGTH,
  MAX_SOURCE_LENGTH,
  type Person as PersonDetails,
  type Prospect,
  type ProspectSummary,
} from "../../server/prospectTypes.ts";
import type { Setup } from "../../server/routes/samples.ts";
import {
  type DuplicateMatch,
  STAGE_LABELS,
  type TrackerDetail,
} from "../../server/trackerTypes.ts";
import { AiErrorNotice } from "./AiErrorNotice.tsx";
import { agent, confirmed } from "./agent.ts";
import { api } from "./api.ts";
import { Blob } from "./Blob.tsx";
import { ConnectClaude } from "./ConnectClaude.tsx";
import { Drafting } from "./Drafting.tsx";
import { FindMore } from "./FindMore.tsx";

type Props = {
  /** Text to open. `nonce` changes each time, so the same text can be opened again. */
  copied: { text: string; nonce: number } | null;
  /** Someone changed on another page. */
  touched: { id: number; nonce: number } | null;
  setup: Setup;
  openRequest?: { id: number; nonce: number } | null;
  onConnected: () => Promise<void>;
  onOpenTab: (tab: Tab) => void;
  onOpenTracker: (id: number) => void;
};
/** Text waiting to be searched. `id` is set when adding to someone already saved. */
type Source = { text: string; edited: boolean; id?: number };

const describe = ({ role, company }: PersonDetails) => [role, company].filter(Boolean).join(" at ");

export function Person({ copied, touched, setup, openRequest, onConnected, onOpenTab, onOpenTracker }: Props) {
  const { connected } = setup;
  const [recent, setRecent] = useState<ProspectSummary[]>([]);
  const [source, setSource] = useState<Source | null>(null);
  const [prospect, setProspect] = useState<Prospect | null>(null);
  const [trackerInfo, setTrackerInfo] = useState<TrackerDetail | null>(null);
  const [pasteDuplicates, setPasteDuplicates] = useState<DuplicateMatch[]>([]);
  const [searching, setSearching] = useState(false);
  const [typing, setTyping] = useState(false);
  const [writing, setWriting] = useState(false);
  const [researching, setResearching] = useState(false);
  /** Looking through the reasons again after picking one. */
  const [rechoosing, setRechoosing] = useState(false);
  const [waiting, setWaiting] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  /** Changes when the person was changed on another page, so their message is shown afresh. */
  const [version, setVersion] = useState(0);
  const [aiError, setAiError] = useState<AiError | null>(null);
  const request = useRef<AbortController | null>(null);
  const findButton = useRef<HTMLButtonElement>(null);

  const loadRecent = useCallback(async () => {
    try {
      setRecent(await api<ProspectSummary[]>("GET", "/api/prospects"));
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);
  useEffect(() => void loadRecent(), [loadRecent]);
  useEffect(() => () => request.current?.abort(), []);

  function start(next: Source | null) {
    setSource(next);
    setProspect(null);
    setTrackerInfo(null);
    setPasteDuplicates([]);
    setTyping(false);
    setWriting(false);
    setResearching(false);
    setRechoosing(false);
    setWaiting("");
    setError("");
    setSaved("");
    setAiError(null);
  }

  // New copied text opens straight away, unless that would throw away something unfinished.
  const unfinished = searching || typing || writing || researching || source?.edited === true;
  const latest = useRef(unfinished);
  latest.current = unfinished;
  useEffect(() => {
    if (!copied) return;
    const { text } = copied;
    if (!latest.current) start({ text, edited: false });
    else if (text) setWaiting(text);
  }, [copied]);
  // So pressing Return is enough to continue.
  useEffect(() => {
    if (source && !source.edited) findButton.current?.focus();
  }, [source]);

  // Checks pasted text for already-saved or already-contacted people.
  useEffect(() => {
    if (!source || source.text.trim().length < 4) {
      setPasteDuplicates([]);
      return;
    }
    const timer = setTimeout(() => {
      void api<{ matches: DuplicateMatch[] }>("POST", "/api/tracker/duplicates", {
        text: source.text,
        ...(source.id !== undefined && { excludeId: source.id }),
      })
        .then(({ matches }) => setPasteDuplicates(matches))
        .catch(() => {});
    }, 220);
    return () => clearTimeout(timer);
  }, [source]);

  async function pasteCopied() {
    const text = await agent!.readCopied();
    if (text) start({ text, edited: false });
    else setError("Nothing is copied yet. Select some text about someone and copy it first.");
  }

  const open = useCallback(
    async (id: number) => {
      try {
        const [found, detail] = await Promise.all([
          api<Prospect>("GET", `/api/prospects/${id}`),
          api<TrackerDetail>("GET", `/api/tracker/${id}`).catch(() => null),
        ]);
        start(null);
        setProspect(found);
        setTrackerInfo(detail);
      } catch (cause) {
        setError((cause as Error).message);
      }
      await loadRecent();
    },
    [loadRecent],
  );

  useEffect(() => {
    if (openRequest) void open(openRequest.id);
  }, [openRequest, open]);

  const showing = useRef<number | null>(null);
  showing.current = prospect?.id ?? null;
  useEffect(() => {
    if (!touched || touched.id !== showing.current || latest.current) return;
    void open(touched.id).then(() => setVersion((n) => n + 1));
  }, [touched, open]);

  async function saveForLater() {
    if (!source) return;
    setError("");
    try {
      await api("POST", "/api/queue/later", { text: source.text });
      const next = waitingRef.current;
      start(null);
      setWaiting(next);
      setSaved("Saved. I'll find reasons, and they'll be waiting under Today.");
      await loadRecent();
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  async function find() {
    if (!source) return;
    const controller = new AbortController();
    request.current = controller;
    setSearching(true);
    setError("");
    setAiError(null);
    try {
      const { text, id } = source;
      const reply = await api<{ type: "done"; id: number } | AiError>(
        "POST",
        "/api/prospects/find",
        { text, id },
        controller.signal,
      );
      if (reply.type === "error") setAiError(reply);
      else {
        const next = waitingRef.current;
        await open(reply.id);
        setWaiting(next);
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError((cause as Error).message);
    } finally {
      setSearching(false);
    }
  }
  const waitingRef = useRef(waiting);
  waitingRef.current = waiting;

  /** Saves a change, then shows the result. */
  async function change(id: number, action: () => Promise<unknown>) {
    setError("");
    try {
      await action();
      const [found, detail] = await Promise.all([
        api<Prospect>("GET", `/api/prospects/${id}`),
        api<TrackerDetail>("GET", `/api/tracker/${id}`).catch(() => null),
      ]);
      setProspect(found);
      setTrackerInfo(detail);
      await loadRecent();
      return true;
    } catch (cause) {
      setError((cause as Error).message);
      return false;
    }
  }

  async function remove({ id, name }: Prospect) {
    if (!confirmed(`Delete ${name || "this person"} and what you saved about them? This can't be undone.`)) return;
    try {
      await api("DELETE", `/api/prospects/${id}`);
      start(null);
    } catch (cause) {
      setError((cause as Error).message);
    }
    await loadRecent();
  }

  const notices = (
    <>
      {waiting && !searching && (
        <div role="status" className="card">
          <p>You copied something new.</p>
          <div className="actions">
            <button type="button" className="primary" onClick={() => start({ text: waiting, edited: false })}>
              Switch to it
            </button>
            <button type="button" className="quiet" onClick={() => setWaiting("")}>
              Ignore
            </button>
          </div>
        </div>
      )}
      {saved && (
        <p role="status" className="note">
          {saved}
        </p>
      )}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </>
  );

  if (searching) {
    return (
      <section className="empty" role="status">
        <Blob size={96} thinking />
        <h2>Looking for a good reason</h2>
        <p>This can take a little while.</p>
        <button type="button" onClick={() => request.current?.abort()}>
          Cancel
        </button>
      </section>
    );
  }

  if (source) {
    const tooLong = source.text.length > MAX_SOURCE_LENGTH;
    return (
      <section>
        {notices}
        <h2>{source.id ? "Add more about them" : "Who's this?"}</h2>
        <p>I'll look for a real reason to reach out.</p>
        {pasteDuplicates.length > 0 && (
          <div className="card warning-card" role="status">
            <strong>Already in your Tracker</strong>
            {pasteDuplicates.map((match) => (
              <p key={match.id} className="note">
                You already saved <strong>{match.name || "this person"}</strong>
                {match.company ? ` at ${match.company}` : ""} ({STAGE_LABELS[match.stage]}
                {match.doNotContact ? " · Do not contact" : ""}).{" "}
                <button type="button" className="quiet link" onClick={() => onOpenTracker(match.id)}>
                  View in Tracker
                </button>
              </p>
            ))}
          </div>
        )}
        {aiError && <AiErrorNotice error={aiError} onConnected={onConnected} onRetry={() => void find()} />}
        {agent && !connected && !aiError && <ConnectClaude onConnected={() => void onConnected()} />}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void find();
          }}
        >
          <textarea
            id="source-text"
            aria-label="Text about one person"
            placeholder="Paste their profile, a post, a talk or a project."
            rows={12}
            value={source.text}
            onChange={(event) => setSource({ ...source, text: event.target.value, edited: true })}
          />
          {tooLong && <p className="error-text">That's too much text. Keep the parts about this person.</p>}
          <p className="note">Nothing is saved or sent to Claude until you press Find reasons{source.id === undefined && " or Save for later"}.</p>
          <div className="actions">
            <button
              ref={findButton}
              type="submit"
              className="primary"
              disabled={!source.text.trim() || tooLong || (agent !== undefined && !connected)}
            >
              Find reasons
            </button>
            {source.id === undefined && (
              <button type="button" disabled={!source.text.trim() || tooLong} onClick={() => void saveForLater()}>
                Save for later
              </button>
            )}
            <button type="button" className="quiet" onClick={() => (source.id ? void open(source.id) : start(null))}>
              Cancel
            </button>
          </div>
        </form>
      </section>
    );
  }

  if (prospect) {
    const { id, angles } = prospect;
    const chosen = angles.find((angle) => angle.chosen);
    // Once a reason is picked, the message gets the space.
    const choosing = !chosen || rechoosing;
    const suggested = angles.some((angle) => angle.origin === "ai");
    const alreadyContacted = trackerInfo !== null && trackerInfo.stage !== "drafting";
    const duplicates = trackerInfo?.duplicates ?? [];
    return (
      <section>
        {notices}
        <Details
          key={id}
          prospect={prospect}
          onTyping={setTyping}
          onSave={(details) => change(id, () => api("PUT", `/api/prospects/${id}`, details))}
        />
        {(alreadyContacted || duplicates.length > 0 || prospect.doNotContact) && (
          <div className={`card ${prospect.doNotContact ? "danger-card" : "warning-card"}`} role="status">
            {prospect.doNotContact && (
              <p>
                <strong>Do not contact:</strong> New drafts and sends are blocked.{" "}
                <button type="button" className="quiet link" onClick={() => onOpenTracker(id)}>
                  Manage in Tracker
                </button>
              </p>
            )}
            {alreadyContacted && trackerInfo && (
              <p className="note">
                Already contacted — current stage: <strong>{STAGE_LABELS[trackerInfo.stage]}</strong>.{" "}
                <button type="button" className="quiet link" onClick={() => onOpenTracker(id)}>
                  Open history in Tracker
                </button>
              </p>
            )}
            {duplicates.map((dup) => (
              <p key={dup.id} className="note">
                Duplicate contact found: <strong>{dup.name || "Unnamed"}</strong>
                {dup.company ? ` at ${dup.company}` : ""} ({STAGE_LABELS[dup.stage]}
                {dup.doNotContact ? " · Do not contact" : ""}).{" "}
                <button type="button" className="quiet link" onClick={() => onOpenTracker(dup.id)}>
                  View in Tracker
                </button>
              </p>
            ))}
          </div>
        )}
        {suggested || chosen ? (
          <h3>{choosing ? "Why reach out?" : "Your reason"}</h3>
        ) : prospect.prep === "pending" ? (
          <p role="status">I'm still looking for reasons. They'll be under Today when they're ready.</p>
        ) : (
          <div className="card">
            <h3>Nothing specific enough here</h3>
            <p>
              I'd rather say so than make something up. Try adding their About section, a post, a talk or a project
              they worked on.
            </p>
            <button type="button" onClick={() => setSource({ text: prospect.sourceText, edited: false, id })}>
              Add more text
            </button>
          </div>
        )}
        <div className="angles" role="group" aria-label="Reasons to reach out">
          {(choosing ? angles : [chosen]).map((angle) => (
            <button
              key={angle.id}
              type="button"
              className="angle"
              aria-pressed={angle.chosen}
              disabled={writing || researching}
              onClick={() => {
                if (!choosing) return setRechoosing(true);
                void change(id, () => api("POST", `/api/prospects/${id}/angles/${angle.id}/choose`)).then(
                  (picked) => picked && setRechoosing(false),
                );
              }}
            >
              <strong>{angle.point}</strong>
              {angle.quote && <q>{angle.quote}</q>}
              <span className="note">{angle.origin === "user" ? "Your own reason" : angle.why}</span>
            </button>
          ))}
        </div>
        {choosing ? (
          <OwnAngle
            key={`own-${id}`}
            onTyping={setTyping}
            onSave={async (point) => {
              const saved = await change(id, () => api("POST", `/api/prospects/${id}/angles`, { point }));
              if (saved) setRechoosing(false);
              return saved;
            }}
          />
        ) : (
          <button type="button" className="quiet own" disabled={writing} onClick={() => setRechoosing(true)}>
            Change reason
          </button>
        )}
        {choosing && !prospect.doNotContact && (
          <FindMore
            key={`more-${id}`}
            prospect={prospect}
            onBusy={setResearching}
            onChanged={() => change(id, async () => {})}
            onFindReasons={() => setSource({ text: prospect.sourceText, edited: false, id })}
            onConnected={onConnected}
          />
        )}
        {(chosen || prospect.drafts.some((draft) => draft.kind === "first")) && (
          <Drafting
            key={`draft-${id}-${version}`}
            prospect={prospect}
            angleId={chosen?.id}
            setup={setup}
            onConnected={onConnected}
            onOpenTab={onOpenTab}
            onBusy={setWriting}
            onEmailSaved={(email) => setProspect((current) => (current ? { ...current, email } : current))}
            onDifferentReason={() => {
              setRechoosing(true);
              window.scrollTo({ top: 0 });
            }}
          />
        )}
        <div className="actions footer">
          <button type="button" onClick={() => start(null)}>
            Done
          </button>
          <button type="button" className="quiet" onClick={() => onOpenTracker(id)}>
            History
          </button>
          {suggested && choosing && (
            <button
              type="button"
              className="quiet"
              onClick={() => setSource({ text: prospect.sourceText, edited: false, id })}
            >
              Look again
            </button>
          )}
          <button type="button" className="quiet push" onClick={() => void remove(prospect)}>
            Delete
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="empty">
      {notices}
      <Blob size={96} />
      <h2>Who's next?</h2>
      {agent ? (
        <>
          <p>Select the text on someone's profile and copy it. Then come back and press this.</p>
          <button type="button" className="primary" onClick={() => void pasteCopied()}>
            Use what I copied
          </button>
          {agent.shortcut && (
            <p className="note tip">
              Faster: after copying, press <kbd>{agent.shortcut}</kbd> in any app.
            </p>
          )}
          <button type="button" className="quiet" onClick={() => start({ text: "", edited: false })}>
            Type or paste it myself
          </button>
        </>
      ) : (
        <>
          <p>Paste something about a person you'd like to meet.</p>
          <button type="button" className="primary" onClick={() => start({ text: "", edited: false })}>
            Paste text
          </button>
        </>
      )}
      {recent.length > 0 && (
        <>
          <h4>Recent</h4>
          <ul className="recent">
            {recent.map((person) => (
              <li key={person.id}>
                <button type="button" onClick={() => void open(person.id)}>
                  <strong>{person.name || "Unnamed person"}</strong>
                  <span className="note">
                    {person.doNotContact
                      ? "Do not contact"
                      : person.chosen
                        ? describe(person)
                        : "No reason picked yet"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

type DetailsInput = PersonDetails & { email: string; sourceUrl: string };

function Details({
  prospect,
  onTyping,
  onSave,
}: {
  prospect: Prospect;
  onTyping: (typing: boolean) => void;
  onSave: (details: DetailsInput) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<DetailsInput | null>(null);
  const edit = (next: DetailsInput | null) => {
    setDraft(next);
    onTyping(next !== null);
  };

  if (!draft) {
    const { name, role, company, email, sourceUrl } = prospect;
    const summary = [describe(prospect) || "I couldn't find their role.", email].filter(Boolean).join(" · ");
    return (
      <>
        <h2>{name || "Who is this?"}</h2>
        <p className="actions">
          <span className="note">{summary}</span>
          <button type="button" className="quiet" onClick={() => edit({ name, role, company, email, sourceUrl })}>
            Edit
          </button>
        </p>
      </>
    );
  }
  const field = (key: keyof DetailsInput, label: string, type = "text") => (
    <label>
      <span className="note">{label}</span>
      <input
        name={key}
        type={type}
        value={draft[key]}
        maxLength={key === "sourceUrl" ? 2000 : key === "email" ? 320 : 200}
        onChange={(event) => edit({ ...draft, [key]: event.target.value })}
      />
    </label>
  );
  return (
    <form
      className="card"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void onSave(draft).then((saved) => saved && edit(null));
      }}
    >
      {field("name", "Name")}
      {field("role", "Role")}
      {field("company", "Company")}
      {field("email", "Email (optional)", "email")}
      {field("sourceUrl", "Link (optional)")}
      <div className="actions">
        <button type="submit" className="primary">
          Save
        </button>
        <button type="button" className="quiet" onClick={() => edit(null)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function OwnAngle({
  onTyping,
  onSave,
}: {
  onTyping: (typing: boolean) => void;
  onSave: (point: string) => Promise<boolean>;
}) {
  const [point, setPoint] = useState<string | null>(null);
  const edit = (next: string | null) => {
    setPoint(next);
    onTyping(next !== null && next.trim() !== "");
  };
  if (point === null) {
    return (
      <button type="button" className="quiet own" onClick={() => edit("")}>
        Write my own reason
      </button>
    );
  }
  return (
    <form
      className="own"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave(point).then((saved) => saved && edit(null));
      }}
    >
      <textarea
        id="own-reason"
        aria-label="Your own reason"
        placeholder="What do you want to bring up?"
        rows={3}
        maxLength={MAX_POINT_LENGTH}
        value={point}
        onChange={(event) => edit(event.target.value)}
      />
      <div className="actions">
        <button type="submit" className="primary" disabled={!point.trim()}>
          Use this
        </button>
        <button type="button" className="quiet" onClick={() => edit(null)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
