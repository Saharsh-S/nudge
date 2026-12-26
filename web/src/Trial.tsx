import { type FormEvent, useCallback, useEffect, useState } from "react";
import { CHANNEL_LABELS } from "../../server/channels.ts";
import {
  formatUsd,
  RATING_LABELS,
  RATINGS,
  REASON_LABELS,
  TRIAL_MAX_MEDIAN_MINUTES,
  TRIAL_SOUNDS_LIKE_ME_TARGET,
  type TrialSummary,
} from "../../server/trialTypes.ts";
import { api } from "./api.ts";

/** Simple 20-message trial page: counts, median active time, ratings, reasons, and estimated API cost. */
export function Trial({ active }: { active: boolean }) {
  const [summary, setSummary] = useState<TrialSummary | null>(null);
  const [usualInput, setUsualInput] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await api<TrialSummary>("GET", "/api/trial");
      setSummary(data);
      setUsualInput(data.usualMinutes !== null ? String(data.usualMinutes) : "");
      setError("");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  async function saveUsual(event: FormEvent) {
    event.preventDefault();
    const minutes = Number(usualInput);
    if (!Number.isFinite(minutes) || minutes < 0.5 || minutes > 120) {
      setError("Enter a number between 0.5 and 120 minutes.");
      return;
    }
    setError("");
    setNotice("");
    try {
      await api("PUT", "/api/trial/usual-minutes", { minutes });
      await load();
      setNotice("Saved usual writing time.");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  if (!summary) {
    return (
      <section>
        <h2>20-message trial</h2>
        {error ? (
          <p role="alert" className="error-text">
            {error}
          </p>
        ) : (
          <p className="note">Loading…</p>
        )}
      </section>
    );
  }

  const timeTarget =
    summary.usualMinutes !== null
      ? Math.min(TRIAL_MAX_MEDIAN_MINUTES, Math.round((summary.usualMinutes / 2) * 10) / 10)
      : TRIAL_MAX_MEDIAN_MINUTES;

  return (
    <section className="trial-page">
      <h2>20-message trial</h2>
      <p className="note">
        Send {summary.goal} real messages, then decide whether this is worth continuing.
      </p>

      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="note">
          {notice}
        </p>
      )}

      <dl className="trial-stats">
        <div className="card">
          <dt className="note">Messages sent</dt>
          <dd>
            <strong>
              {summary.sentCount} of {summary.goal}
            </strong>
          </dd>
        </div>

        <div className="card">
          <dt className="note">Median active time</dt>
          <dd>
            <strong>
              {summary.medianActiveMinutes !== null ? `${summary.medianActiveMinutes} min` : "—"}
            </strong>
            <span className="note">
              Target: under {timeTarget} min
              {summary.usualMinutes !== null ? ` (half of ${summary.usualMinutes} min)` : ""}
            </span>
          </dd>
        </div>

        <div className="card">
          <dt className="note">Estimated API cost</dt>
          <dd>
            <strong>{formatUsd(summary.estimatedCostUsd)}</strong>
            <span className="note">
              {(summary.totalInputTokens + summary.totalOutputTokens).toLocaleString("en-US")} tokens logged
            </span>
          </dd>
        </div>
      </dl>

      <div className="card">
        <h3>Ratings</h3>
        <ul className="trial-list">
          {RATINGS.map((key) => (
            <li key={key}>
              <span>{RATING_LABELS[key]}</span>
              <strong>{summary.ratings[key]}</strong>
            </li>
          ))}
        </ul>
        <p className="note trial-target">
          Continue target: at least {TRIAL_SOUNDS_LIKE_ME_TARGET} of {summary.goal} rated “Sounds like me”.
        </p>
      </div>

      <div className="card">
        <h3>Common reasons</h3>
        {summary.commonReasons.length === 0 ? (
          <p className="note">None noted yet.</p>
        ) : (
          <ul className="trial-list">
            {summary.commonReasons.map(({ reason, count }) => (
              <li key={reason}>
                <span>{REASON_LABELS[reason]}</span>
                <strong>{count}</strong>
              </li>
            ))}
          </ul>
        )}
      </div>

      <form className="card" onSubmit={(event) => void saveUsual(event)}>
        <h3>Your usual time</h3>
        <p className="note">How many minutes you would normally take to write one message on your own.</p>
        <div className="ask">
          <input
            aria-label="Usual minutes per message"
            type="number"
            step="0.5"
            min="0.5"
            max="120"
            placeholder="e.g. 10"
            value={usualInput}
            onChange={(event) => setUsualInput(event.target.value)}
          />
          <button type="submit" disabled={!usualInput.trim()}>
            Save
          </button>
        </div>
      </form>

      {summary.messages.length > 0 && (
        <details className="trial-messages">
          <summary>Saved sent messages ({summary.messages.length})</summary>
          <ul className="trial-list">
            {summary.messages.map((m) => (
              <li key={m.eventId}>
                <span>
                  {m.prospectName || "Unnamed person"} · {CHANNEL_LABELS[m.channel]}
                </span>
                <span className="note">
                  {Math.round((m.activeSeconds / 60) * 10) / 10} min
                  {m.rating ? ` · ${RATING_LABELS[m.rating]}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
