import { useCallback, useEffect, useRef, useState } from "react";
import type { AiError } from "../../server/ai/events.ts";
import { CHANNEL_LABELS, CHANNELS, type Channel } from "../../server/channels.ts";
import type { Sample } from "../../server/routes/samples.ts";
import { MAX_RULE_LENGTH, MIN_RULE_MESSAGES, type Rule, type RuleState } from "../../server/ruleTypes.ts";
import { AiErrorNotice } from "./AiErrorNotice.tsx";
import { agent } from "./agent.ts";
import { api } from "./api.ts";

type Props = { samples: Sample[]; connected: boolean; onConnected: () => Promise<void>; onChanged: () => Promise<void> };
type Update = Partial<Pick<Rule, "status" | "text" | "channel">>;

/** Corrections the user keeps making, and the rules they approved from them. */
export function Rules({ samples, connected, onConnected, onChanged }: Props) {
  const [state, setState] = useState<RuleState | null>(null);
  const [looking, setLooking] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [aiError, setAiError] = useState<AiError | null>(null);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await api<RuleState>("GET", "/api/rules"));
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);
  // The samples are read again whenever this page opens, so this is too.
  useEffect(() => void load(), [load, samples]);
  useEffect(() => () => request.current?.abort(), []);

  async function look() {
    const controller = new AbortController();
    request.current = controller;
    setLooking(true);
    setMessage("");
    setError("");
    setAiError(null);
    try {
      const reply = await api<{ type: "done"; found: number } | AiError>("POST", "/api/rules/find", undefined, controller.signal);
      if (reply.type === "error") setAiError(reply);
      else if (reply.found === 0) setMessage("Nothing you've changed the same way often enough. That's fine.");
      await load();
    } catch (cause) {
      if (!controller.signal.aborted) setError((cause as Error).message);
    } finally {
      setLooking(false);
    }
  }

  async function run(action: () => Promise<unknown>) {
    setError("");
    setMessage("");
    try {
      await action();
    } catch (cause) {
      setError((cause as Error).message);
    }
    await load();
    await onChanged();
  }
  const update = (id: number) => (change: Update) => run(() => api("PUT", `/api/rules/${id}`, change));

  if (!state) return null;
  const { rules, changes, fresh } = state;
  if (rules.length === 0 && changes.length === 0) return null;
  const list = (title: string, shown: Rule[]) =>
    shown.length > 0 && (
      <>
        <h4>{title}</h4>
        <ul className="traits">
          {shown.map((rule) => (
            <RuleItem key={rule.id} rule={rule} onUpdate={update(rule.id)} />
          ))}
        </ul>
      </>
    );
  const enough = changes.length >= MIN_RULE_MESSAGES;

  return (
    <div className="rules">
      <h3>What you keep changing</h3>
      <p>When you make the same change in {MIN_RULE_MESSAGES} or more messages, I can suggest a rule. You decide.</p>
      <div className="actions">
        <button
          type="button"
          className={fresh >= MIN_RULE_MESSAGES ? "primary" : ""}
          disabled={!enough || looking || (agent !== undefined && !connected)}
          onClick={() => void look()}
        >
          Look for patterns
        </button>
        {looking ? (
          <button type="button" onClick={() => request.current?.abort()}>
            Cancel
          </button>
        ) : (
          fresh >= MIN_RULE_MESSAGES && (
            <button type="button" className="quiet" onClick={() => void run(() => api("POST", "/api/rules/later"))}>
              Not now
            </button>
          )
        )}
        <span role="status" className="note">
          {looking
            ? "Comparing my drafts with what you sent…"
            : message || (enough ? "" : `${changes.length} of ${MIN_RULE_MESSAGES} changed messages so far`)}
        </span>
      </div>
      {aiError && <AiErrorNotice error={aiError} onConnected={onConnected} onRetry={() => void look()} />}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}

      {list("Should I remember this?", rules.filter(({ status }) => status === "proposed"))}
      {list("Rules I follow", rules.filter(({ status }) => status === "active"))}
      {list("Turned off", rules.filter(({ status }) => status === "off"))}
      {rules.some(({ status }) => status === "rejected") && (
        <details>
          <summary>Rejected ({rules.filter(({ status }) => status === "rejected").length})</summary>
          {list("I won't suggest these again", rules.filter(({ status }) => status === "rejected"))}
        </details>
      )}
      {changes.length > 0 && (
        <details>
          <summary>My drafts beside what you sent ({changes.length})</summary>
          {changes.map((change) => (
            <div key={change.eventId} className="card compare">
              <strong>{change.name || "Unnamed person"}</strong>
              <span className="note"> {CHANNEL_LABELS[change.channel]}</span>
              <p className="note">My first draft</p>
              <p className="saved-message">{change.first}</p>
              <p className="note">You sent</p>
              <p className="saved-message">{change.sent}</p>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

function RuleItem({ rule, onUpdate }: { rule: Rule; onUpdate: (change: Update) => Promise<void> }) {
  const [text, setText] = useState<string | null>(null);
  const { status, examples } = rule;

  if (text !== null) {
    return (
      <li>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            // Editing a suggestion accepts it. Editing one that's off leaves it off.
            void onUpdate({ text, ...(status === "proposed" && { status: "active" }) }).then(() => setText(null));
          }}
        >
          <textarea
            aria-label="What should the rule say?"
            rows={3}
            maxLength={MAX_RULE_LENGTH}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <div className="actions">
            <button type="submit" disabled={!text.trim()}>
              {status === "proposed" ? "Save and use" : "Save"}
            </button>
            <button type="button" className="quiet" onClick={() => setText(null)}>
              Cancel
            </button>
          </div>
        </form>
      </li>
    );
  }
  return (
    <li>
      <p className="trait-text">{rule.text}</p>
      {examples.length > 0 ? (
        <details open={status === "proposed"}>
          <summary>You did this in {examples.length} messages</summary>
          {examples.map(({ eventId, name, before, after }) => (
            <p key={eventId} className="edit-example">
              <span className="note">{name || "Unnamed person"}</span>
              {before && <del>{before}</del>}
              {after ? <ins>{after}</ins> : <span className="note">removed</span>}
            </p>
          ))}
        </details>
      ) : (
        <p className="note">The messages behind this were deleted.</p>
      )}
      <div className="actions">
        {status === "proposed" && (
          <button type="button" onClick={() => void onUpdate({ status: "active" })}>
            Accept
          </button>
        )}
        {status === "active" && (
          <button type="button" onClick={() => void onUpdate({ status: "off" })}>
            Turn off
          </button>
        )}
        {status === "off" && (
          <button type="button" onClick={() => void onUpdate({ status: "active" })}>
            Turn on
          </button>
        )}
        {status === "rejected" ? (
          <button type="button" className="quiet" onClick={() => void onUpdate({ status: "proposed" })}>
            Undo
          </button>
        ) : (
          <button type="button" className="quiet" onClick={() => setText(rule.text)}>
            Edit
          </button>
        )}
        {status === "proposed" && (
          <button type="button" className="quiet" onClick={() => void onUpdate({ status: "rejected" })}>
            Reject
          </button>
        )}
        {status !== "rejected" && (
          <select
            aria-label="Where this rule applies"
            value={rule.channel ?? ""}
            onChange={(event) => void onUpdate({ channel: (event.target.value || null) as Channel | null })}
          >
            <option value="">Everywhere</option>
            {CHANNELS.map((channel) => (
              <option key={channel} value={channel}>
                Only for {CHANNEL_LABELS[channel]}
              </option>
            ))}
          </select>
        )}
      </div>
    </li>
  );
}
