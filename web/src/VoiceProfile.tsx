import { useCallback, useEffect, useRef, useState } from "react";
import type { AiError } from "../../server/ai/events.ts";
import { CHANNEL_LABELS, CHANNELS } from "../../server/channels.ts";
import {
  confidence,
  isUsed,
  MIN_CHANNEL_SAMPLES,
  MIN_SAMPLES,
  type Profile,
  type ProfileState,
  SECTION_LABELS,
  SECTIONS,
  type Trait,
} from "../../server/profileTypes.ts";
import type { Sample } from "../../server/routes/samples.ts";
import { AiErrorNotice } from "./AiErrorNotice.tsx";
import { api } from "./api.ts";

export function VoiceProfile({ samples, disabled }: { samples: Sample[]; disabled: boolean }) {
  const [state, setState] = useState<ProfileState | null>(null);
  const [error, setError] = useState("");
  const [aiError, setAiError] = useState<AiError | null>(null);
  const [learning, setLearning] = useState(false);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await api<ProfileState>("GET", "/api/profile"));
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);
  // Changing a sample can remove examples, so reload whenever they change.
  useEffect(() => void load(), [load, samples]);
  useEffect(() => () => request.current?.abort(), []);

  async function run(action: () => Promise<unknown>) {
    setError("");
    try {
      await action();
    } catch (cause) {
      setError((cause as Error).message);
    }
    await load();
  }

  async function learn() {
    const controller = new AbortController();
    request.current = controller;
    setLearning(true);
    setAiError(null);
    setError("");
    try {
      const reply = await api<{ type: "done" } | AiError>("POST", "/api/profile/learn", undefined, controller.signal);
      if (reply.type === "error") setAiError(reply);
      await load();
    } catch (cause) {
      if (!controller.signal.aborted) setError((cause as Error).message);
    } finally {
      setLearning(false);
    }
  }

  function reset() {
    const question = "Delete your voice profile and every saved version? Your samples stay. This can't be undone.";
    if (window.confirm(question)) void run(() => api("DELETE", "/api/profile"));
  }

  if (!state) return error ? <ErrorText text={error} /> : null;
  const { draft, active, archived } = state;
  const missing = MIN_SAMPLES - samples.length;
  return (
    <section>
      <h2>Voice profile</h2>
      <p>
        The app studies all your samples together and describes how you write. You decide which points are right, and
        only those are used.
      </p>
      {missing > 0 && (
        <p>
          <strong>
            Add {missing} more {missing === 1 ? "sample" : "samples"} under My writing to start.
          </strong>
        </p>
      )}
      <div className="actions">
        <button type="button" disabled={disabled || missing > 0 || learning} onClick={() => void learn()}>
          {draft || active ? "Learn my voice again" : "Learn my voice"}
        </button>
        {learning && (
          <button type="button" onClick={() => request.current?.abort()}>
            Cancel
          </button>
        )}
        <span role="status" className="note">
          {learning && `Reading ${samples.length} samples. This can take a minute.`}
        </span>
      </div>
      {aiError && <AiErrorNotice error={aiError} onRetry={() => void learn()} />}
      {error && <ErrorText text={error} />}

      {draft && <DraftReview draft={draft} hasActive={active !== null} samples={samples} run={run} />}

      {active && (
        <>
          <h3>In use now</h3>
          <p className="note">
            Approved {formatDate(active.approvedAt)}. Points in use: {active.traits.filter(isUsed).length}.{" "}
            <a href="/api/profile/export" download>
              Download as Markdown
            </a>
          </p>
          {draft ? (
            <details>
              <summary>Show the profile in use</summary>
              <TraitList profile={active} samples={samples} run={run} />
            </details>
          ) : (
            <TraitList profile={active} samples={samples} run={run} />
          )}
        </>
      )}

      {archived.length > 0 && (
        <>
          <h3>Earlier versions</h3>
          <ul>
            {archived.map((version) => (
              <li key={version.id}>
                Approved {formatDate(version.approvedAt)} · points used: {version.used}{" "}
                <button type="button" onClick={() => void run(() => api("POST", `/api/profile/${version.id}/restore`))}>
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {(draft || active) && (
        <p>
          <button type="button" disabled={learning} onClick={reset}>
            Start over
          </button>
        </p>
      )}
    </section>
  );
}

type Run = (action: () => Promise<unknown>) => Promise<void>;
type ListProps = { profile: Profile; samples: Sample[]; run: Run };

function DraftReview({
  draft,
  hasActive,
  samples,
  run,
}: {
  draft: Profile;
  hasActive: boolean;
  samples: Sample[];
  run: Run;
}) {
  const used = draft.traits.filter(isUsed).length;
  const undecided = draft.traits.filter((trait) => trait.status === "pending").length;

  function discard() {
    if (window.confirm("Discard this version, including the choices you made in it?")) {
      void run(() => api("DELETE", "/api/profile/draft"));
    }
  }

  return (
    <>
      <h3>Ready for your review</h3>
      <p>
        Confirm what sounds right, fix what's close and reject the rest.
        {hasActive && " Your current profile stays in use until you approve this one."}
      </p>
      <TraitList profile={draft} samples={samples} run={run} />
      <div className="actions">
        <button
          type="button"
          disabled={used === 0}
          onClick={() => void run(() => api("POST", `/api/profile/${draft.id}/approve`))}
        >
          Use this profile
        </button>
        <button type="button" onClick={discard}>
          Discard
        </button>
        <span role="status" className="note">
          {used} approved, {undecided} undecided.{undecided > 0 && " Undecided points won't be used."}
        </span>
      </div>
    </>
  );
}

function TraitList({ profile, samples, run }: ListProps) {
  const item = (trait: Trait) => <TraitItem key={trait.id} trait={trait} profileId={profile.id} run={run} />;
  return (
    <>
      {SECTIONS.map((section) => {
        const traits = profile.traits.filter((trait) => trait.channel === null && trait.section === section);
        return (
          traits.length > 0 && (
            <div key={section}>
              <h4>{SECTION_LABELS[section]}</h4>
              <ul className="traits">{traits.map(item)}</ul>
            </div>
          )
        );
      })}
      {CHANNELS.map((channel) => {
        const traits = profile.traits.filter((trait) => trait.channel === channel);
        const enough = samples.filter((sample) => sample.channel === channel).length >= MIN_CHANNEL_SAMPLES;
        return (
          <div key={channel}>
            <h4>Only for: {CHANNEL_LABELS[channel]}</h4>
            {traits.length > 0 && <ul className="traits">{traits.map(item)}</ul>}
            {traits.length === 0 && (
              <p className="note">{enough ? "Nothing different from your usual style." : "Not enough samples"}</p>
            )}
          </div>
        );
      })}
    </>
  );
}

const STATUS_LABELS = { pending: "", confirmed: "Confirmed", edited: "Edited by you", rejected: "Rejected" };

function TraitItem({ trait, profileId, run }: { trait: Trait; profileId: number; run: Run }) {
  const [text, setText] = useState<string | null>(null);
  const url = `/api/profile/${profileId}/traits/${trait.id}`;
  const decide = (status: Trait["status"]) => void run(() => api("PUT", url, { status }));
  const [example, ...more] = trait.evidence;

  if (text !== null) {
    return (
      <li>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              await api("PUT", url, { text });
              setText(null);
            });
          }}
        >
          <label htmlFor={trait.id}>What should it say?</label>
          <textarea
            id={trait.id}
            rows={3}
            maxLength={500}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <div className="actions">
            <button type="submit" disabled={!text.trim()}>
              Save
            </button>
            <button type="button" onClick={() => setText(null)}>
              Cancel
            </button>
          </div>
        </form>
      </li>
    );
  }
  return (
    <li data-status={trait.status}>
      <p className="trait-text">{trait.text}</p>
      {example ? (
        <>
          <blockquote>{example.quote}</blockquote>
          <p className="note">
            In {trait.evidence.length} of {trait.outOf} samples · {confidence(trait)} confidence
          </p>
          {more.length > 0 && (
            <details>
              <summary>More examples</summary>
              {more.map(({ sampleId, quote }) => (
                <blockquote key={sampleId}>{quote}</blockquote>
              ))}
            </details>
          )}
        </>
      ) : (
        <p className="note">The samples behind this were changed or deleted.</p>
      )}
      <div className="actions">
        {trait.status === "pending" ? (
          <>
            <button type="button" onClick={() => decide("confirmed")}>
              Confirm
            </button>
            <button type="button" onClick={() => setText(trait.text)}>
              Edit
            </button>
            <button type="button" onClick={() => decide("rejected")}>
              Reject
            </button>
          </>
        ) : (
          <>
            <strong>{STATUS_LABELS[trait.status]}</strong>
            <button type="button" onClick={() => setText(trait.text)}>
              Edit
            </button>
            <button type="button" onClick={() => decide("pending")}>
              Undo
            </button>
          </>
        )}
      </div>
    </li>
  );
}

const ErrorText = ({ text }: { text: string }) => (
  <p role="alert" className="error-text">
    {text}
  </p>
);

const formatDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
