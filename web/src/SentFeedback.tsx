import { type FormEvent, useState } from "react";
import {
  type Rating,
  RATING_LABELS,
  RATINGS,
  type Reason,
  REASON_LABELS,
  REASONS,
  type SentRecord,
} from "../../server/trialTypes.ts";
import { api } from "./api.ts";

type Props = {
  sent: SentRecord;
  askUsualMinutes: boolean;
  onUpdated: (sent: SentRecord) => void;
  onUsualSaved: () => void;
};

/** Post-send card: one rating question, optional reasons, and a one-time usual writing time box. */
export function SentFeedback({ sent, askUsualMinutes, onUpdated, onUsualSaved }: Props) {
  const [rating, setRating] = useState<Rating | null>(sent.rating);
  const [reasons, setReasons] = useState<Reason[]>(sent.reasons);
  const [usual, setUsual] = useState("");
  const [savedNotice, setSavedNotice] = useState("");
  const [error, setError] = useState("");

  async function save(nextRating: Rating, nextReasons: Reason[]) {
    setRating(nextRating);
    setReasons(nextReasons);
    setError("");
    try {
      const updated = await api<SentRecord>("PUT", `/api/trial/events/${sent.eventId}/feedback`, {
        rating: nextRating,
        reasons: nextReasons,
      });
      onUpdated(updated);
      setSavedNotice("Saved.");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  async function saveSample() {
    setError("");
    try {
      await api("POST", `/api/trial/events/${sent.eventId}/sample`);
      onUpdated({ ...sent, rating: "sounds_like_me", savedAsSample: true });
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  function toggleReason(reason: Reason) {
    const nextReasons = reasons.includes(reason)
      ? reasons.filter((item) => item !== reason)
      : [...reasons, reason];
    setReasons(nextReasons);
    if (rating) void save(rating, nextReasons);
  }

  async function saveUsual(event: FormEvent) {
    event.preventDefault();
    const minutes = Number(usual);
    if (!Number.isFinite(minutes) || minutes < 0.5 || minutes > 120) {
      setError("Enter a number between 0.5 and 120 minutes.");
      return;
    }
    setError("");
    try {
      await api("PUT", "/api/trial/usual-minutes", { minutes });
      onUsualSaved();
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  const mins = Math.round((sent.activeSeconds / 60) * 10) / 10;

  return (
    <div className="card trial-feedback">
      <div className="checks-head">
        <strong>Marked as sent</strong>
        <span className="note">{mins} min active</span>
      </div>

      <p className="trial-q">How did that message sound?</p>
      <div className="quick" role="group" aria-label="How did it sound?">
        {RATINGS.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={rating === option}
            className="rating-btn"
            onClick={() => void save(option, reasons)}
          >
            {RATING_LABELS[option]}
          </button>
        ))}
      </div>

      <div className="reasons-block">
        <span className="note">Optional reasons:</span>
        <div className="quick" role="group" aria-label="Optional reasons">
          {REASONS.map((reason) => (
            <button
              key={reason}
              type="button"
              aria-pressed={reasons.includes(reason)}
              className="reason-btn"
              onClick={() => toggleReason(reason)}
            >
              {REASON_LABELS[reason]}
            </button>
          ))}
        </div>
      </div>

      {rating === "sounds_like_me" && (
        <p className="actions">
          {sent.savedAsSample ? (
            <span role="status" className="note">
              Saved as a writing sample.
            </span>
          ) : (
            <button type="button" onClick={() => void saveSample()}>
              Save as a sample
            </button>
          )}
        </p>
      )}

      {savedNotice && (
        <p role="status" className="note trial-saved">
          {savedNotice}
        </p>
      )}

      {askUsualMinutes && (
        <form className="usual-form" onSubmit={(event) => void saveUsual(event)}>
          <label htmlFor="usual-minutes" className="note">
            Asked once: how many minutes would you normally take to write a message like this?
          </label>
          <div className="ask">
            <input
              id="usual-minutes"
              type="number"
              step="0.5"
              min="0.5"
              max="120"
              placeholder="e.g. 10"
              value={usual}
              onChange={(event) => setUsual(event.target.value)}
            />
            <button type="submit" disabled={!usual.trim()}>
              Save
            </button>
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </div>
  );
}
