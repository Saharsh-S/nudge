import { useCallback, useEffect, useMemo, useState } from "react";
import { CHANNEL_LABELS, type Channel } from "../../server/channels.ts";
import {
  EVENT_KINDS,
  type EventKind,
  MAX_EVENT_NOTE_LENGTH,
  STAGE_LABELS,
  STAGES,
  type Stage,
  type TrackerDetail,
  type TrackerEvent,
  type TrackerRow,
} from "../../server/trackerTypes.ts";
import { type DraftKind, KIND_LABELS } from "../../server/draftTypes.ts";
import { type FollowUpList, type FollowUpSettings, localDate } from "../../server/followUpTypes.ts";
import type { Tab } from "../../server/nextStepTypes.ts";
import type { Setup } from "../../server/routes/samples.ts";
import { confirmed } from "./agent.ts";
import { api } from "./api.ts";
import { Conversation, DueList, type Move } from "./FollowUps.tsx";

function formatShortDate(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function channelName(channel: Channel | null): string {
  if (!channel) return "—";
  return channel === "linkedin_note" ? "LinkedIn note" : CHANNEL_LABELS[channel];
}

export function Tracker({
  active,
  setup,
  onConnected,
  onOpenTab,
  selectedId,
  onSelectId,
  onOpenPerson,
}: {
  active: boolean;
  setup: Setup;
  onConnected: () => Promise<void>;
  onOpenTab: (tab: Tab) => void;
  selectedId: number | null;
  onSelectId: (id: number | null) => void;
  onOpenPerson: (id: number) => void;
}) {
  const [rows, setRows] = useState<TrackerRow[]>([]);
  const [detail, setDetail] = useState<TrackerDetail | null>(null);
  const [query, setQuery] = useState("");
  const [stageFilter, setStageFilter] = useState<Stage | "all">("all");
  const [expandedRow, setExpandedRow] = useState<number | null>(null);
  const [rowNote, setRowNote] = useState("");
  const [detailNote, setDetailNote] = useState("");
  /** The day a stage change happened, or "" for today. */
  const [detailDate, setDetailDate] = useState("");
  const [followUps, setFollowUps] = useState<FollowUpList | null>(null);
  /** Who to start writing to as soon as their page opens. */
  const [compose, setCompose] = useState<{ id: number; kind: DraftKind | null } | null>(null);
  const [undoBanner, setUndoBanner] = useState<{ eventId: number; label: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const loadList = useCallback(async () => {
    try {
      const [nextRows, nextFollowUps] = await Promise.all([
        api<TrackerRow[]>("GET", "/api/tracker"),
        api<FollowUpList>("GET", "/api/follow-ups"),
      ]);
      setRows(nextRows);
      setFollowUps(nextFollowUps);
      setError("");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);

  const loadDetail = useCallback(async (id: number) => {
    try {
      setDetail(await api<TrackerDetail>("GET", `/api/tracker/${id}`));
      setError("");
    } catch (cause) {
      setError((cause as Error).message);
      setDetail(null);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void loadList();
    if (selectedId !== null) void loadDetail(selectedId);
  }, [active, selectedId, loadList, loadDetail]);

  // A note or date typed for one person must not end up on the next.
  useEffect(() => {
    setDetailNote("");
    setDetailDate("");
  }, [selectedId]);

  const stageCounts = useMemo(() => {
    const counts: Record<string, number> = { all: rows.length };
    for (const s of STAGES) counts[s] = 0;
    for (const row of rows) counts[row.stage] = (counts[row.stage] ?? 0) + 1;
    return counts;
  }, [rows]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (stageFilter !== "all" && row.stage !== stageFilter) return false;
      if (!q) return true;
      return [row.name, row.role, row.company, row.email, row.latestNote]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [rows, query, stageFilter]);

  async function recordStage(prospectId: number, prospectName: string, kind: EventKind, note: string, date = "") {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ event: TrackerEvent; detail: TrackerDetail }>(
        "POST",
        `/api/tracker/${prospectId}/events`,
        { kind, note, ...(date && { date }) },
      );
      setUndoBanner({
        eventId: result.event.id,
        label: `Updated ${prospectName || "contact"} to ${STAGE_LABELS[kind]}`,
      });
      if (selectedId === prospectId) {
        setDetail(result.detail);
        setDetailNote("");
        setDetailDate("");
      } else {
        setRowNote("");
        setExpandedRow(null);
      }
      await loadList();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function undoEvent(eventId: number) {
    const attached = detail?.notes.some((note) => note.eventId === eventId);
    if (attached && !confirmed("This also removes the text you saved with it. Undo it?")) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ detail: TrackerDetail | null }>("DELETE", `/api/tracker/events/${eventId}`);
      if (undoBanner?.eventId === eventId) setUndoBanner(null);
      if (result.detail && selectedId === result.detail.id) {
        setDetail(result.detail);
      }
      await loadList();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function move(id: number, change: Move) {
    setBusy(true);
    setError("");
    try {
      const updated =
        typeof change === "string"
          ? await api<TrackerDetail>("POST", `/api/follow-ups/${id}/${change}`)
          : await api<TrackerDetail>("POST", `/api/follow-ups/${id}/snooze`, { until: change.snooze });
      if (selectedId === id) setDetail(updated);
      await loadList();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveSettings(settings: FollowUpSettings) {
    setError("");
    try {
      setFollowUps(await api<FollowUpList>("PUT", "/api/follow-ups/settings", settings));
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  async function toggleDoNotContact(prospectId: number, next: boolean) {
    setBusy(true);
    setError("");
    try {
      const updated = await api<TrackerDetail>("PUT", `/api/tracker/${prospectId}/do-not-contact`, {
        doNotContact: next,
      });
      setDetail(updated);
      await loadList();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (selectedId !== null && detail) {
    return (
      <section className="tracker">
        <div className="actions">
          <button
            type="button"
            className="quiet"
            onClick={() => {
              onSelectId(null);
              setDetail(null);
              setCompose(null);
            }}
          >
            ← All contacts
          </button>
          <button type="button" className="push" onClick={() => onOpenPerson(detail.id)}>
            Open in Person
          </button>
        </div>

        {error && (
          <p role="alert" className="error-text">
            {error}
          </p>
        )}

        {undoBanner && (
          <div role="status" className="card undo-banner">
            <span>{undoBanner.label}.</span>
            <button type="button" disabled={busy} onClick={() => void undoEvent(undoBanner.eventId)}>
              Undo
            </button>
          </div>
        )}

        <div className="tracker-header">
          <div>
            <h2>{detail.name || "Unnamed person"}</h2>
            <p className="note">
              {[detail.role, detail.company].filter(Boolean).join(" at ") || "Role not saved"}
              {detail.email ? ` · ${detail.email}` : ""}
            </p>
          </div>
          <div className="tracker-badges">
            <span className={`stage-badge stage-${detail.stage}`}>{STAGE_LABELS[detail.stage]}</span>
            {detail.doNotContact && <span className="dnc-badge">Do not contact</span>}
          </div>
        </div>

        {detail.duplicates.length > 0 && (
          <div className="card warning-card" role="status">
            <strong>Possible duplicate contact</strong>
            {detail.duplicates.map((dup) => (
              <p key={dup.id} className="note">
                You also have <strong>{dup.name || "another contact"}</strong>
                {dup.company ? ` at ${dup.company}` : ""} ({STAGE_LABELS[dup.stage]}
                {dup.lastContactAt ? ` · ${formatShortDate(dup.lastContactAt)}` : ""}).{" "}
                <button type="button" className="quiet link" onClick={() => onSelectId(dup.id)}>
                  View their page
                </button>
              </p>
            ))}
          </div>
        )}

        <div className={`card ${detail.doNotContact ? "danger-card" : ""}`}>
          <div className="data-head">
            <strong>Do not contact</strong>
            <button
              type="button"
              className={detail.doNotContact ? "" : "danger"}
              disabled={busy}
              onClick={() => void toggleDoNotContact(detail.id, !detail.doNotContact)}
            >
              {detail.doNotContact ? "Allow contact again" : "Mark Do not contact"}
            </button>
          </div>
          <p className="note">
            {detail.doNotContact
              ? "Blocked everywhere: no new drafts, handoffs, or nudges can be created for this person."
              : "Turns off new drafts and send handoffs for this person everywhere in the app."}
          </p>
        </div>

        <Conversation
          key={detail.id}
          detail={detail}
          setup={setup}
          busy={busy}
          compose={compose?.id === detail.id ? compose.kind : null}
          onMove={(id, change) => void move(id, change)}
          onClose={(id, name) => void recordStage(id, name, "closed", "")}
          onDetail={setDetail}
          onChanged={() => {
            void loadList();
            void loadDetail(detail.id);
          }}
          onConnected={onConnected}
          onOpenTab={onOpenTab}
        />

        <div className="card">
          <strong>Update stage</strong>
          <p className="note">Every change is dated and can be undone anytime.</p>
          <input
            type="text"
            aria-label="Optional note for this stage update"
            placeholder="Optional note (e.g. replied warmly, suggested Tuesday)"
            maxLength={MAX_EVENT_NOTE_LENGTH}
            value={detailNote}
            onChange={(event) => setDetailNote(event.target.value)}
          />
          <label className="date-row note">
            When it happened
            <input
              type="date"
              max={localDate(new Date())}
              value={detailDate || localDate(new Date())}
              onChange={(event) => setDetailDate(event.target.value)}
            />
          </label>
          <div className="quick" role="group" aria-label="One-click stage updates">
            {EVENT_KINDS.map((kind) => (
              <button
                key={kind}
                type="button"
                aria-pressed={detail.stage === kind}
                disabled={busy}
                onClick={() => void recordStage(detail.id, detail.name, kind, detailNote, detailDate)}
              >
                {STAGE_LABELS[kind]}
              </button>
            ))}
          </div>
        </div>

        <h3>History</h3>
        {detail.events.length === 0 ? (
          <p className="note">No stage updates yet — currently Drafting.</p>
        ) : (
          <ul className="timeline">
            {detail.events.map((ev) => (
              <li key={ev.id} className="card timeline-item">
                <div className="data-head">
                  <div>
                    <span className={`stage-badge stage-${ev.kind}`}>{STAGE_LABELS[ev.kind]}</span>{" "}
                    <span className="note">
                      {ev.kind === "sent" && ev.draftKind !== "first" ? `${KIND_LABELS[ev.draftKind]} · ` : ""}
                      {channelName(ev.channel)}
                    </span>
                  </div>
                  <div className="timeline-right">
                    <span className="note">{formatDateTime(ev.createdAt)}</span>
                    <button
                      type="button"
                      className="quiet"
                      disabled={busy}
                      onClick={() => void undoEvent(ev.id)}
                    >
                      Undo
                    </button>
                  </div>
                </div>
                {ev.note && <p className="timeline-note">{ev.note}</p>}
              </li>
            ))}
          </ul>
        )}

        <h3>Messages</h3>
        {detail.drafts.length === 0 ? (
          <p className="note">No saved messages yet.</p>
        ) : (
          detail.drafts.map((draft) => (
            <div key={draft.id} className="card">
              <div className="data-head">
                <strong>
                  {draft.kind === "first" ? "" : `${KIND_LABELS[draft.kind]} · `}
                  {channelName(draft.channel)}
                </strong>
                <span className="note">{draft.sent ? `Sent ${formatShortDate(draft.sent.sentAt)}` : "Draft"}</span>
              </div>
              {draft.subject && <p className="note">Subject: {draft.subject}</p>}
              <p className="saved-message">{draft.body || "(Empty draft)"}</p>
            </div>
          ))
        )}

        <h3>Source text</h3>
        <div className="card">
          {detail.sourceUrl && (
            <p className="note">
              <a href={detail.sourceUrl} target="_blank" rel="noopener noreferrer">
                {detail.sourceUrl}
              </a>
            </p>
          )}
          <p className="saved-message">{detail.sourceText || "No source text saved."}</p>
        </div>
      </section>
    );
  }

  return (
    <section className="tracker">
      <h2>Tracker</h2>
      <p className="note">Everyone you&apos;ve drafted or contacted, with stages from your saved events.</p>

      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}

      {undoBanner && (
        <div role="status" className="card undo-banner">
          <span>{undoBanner.label}.</span>
          <button type="button" disabled={busy} onClick={() => void undoEvent(undoBanner.eventId)}>
            Undo
          </button>
        </div>
      )}

      {followUps && (
        <DueList
          due={followUps.due}
          settings={followUps.settings}
          busy={busy}
          onOpen={(id, kind) => {
            setCompose({ id, kind });
            onSelectId(id);
          }}
          onMove={(id, change) => void move(id, change)}
          onClose={(id, name) => void recordStage(id, name, "closed", "")}
          onSettings={(settings) => void saveSettings(settings)}
        />
      )}

      <input
        type="search"
        aria-label="Search contacts"
        placeholder="Search by name, company, email, or note…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />

      <div className="channels" role="group" aria-label="Filter by stage">
        <button type="button" aria-pressed={stageFilter === "all"} onClick={() => setStageFilter("all")}>
          All ({stageCounts.all ?? 0})
        </button>
        {STAGES.map((stage) => (
          <button
            key={stage}
            type="button"
            aria-pressed={stageFilter === stage}
            onClick={() => setStageFilter(stage)}
          >
            {STAGE_LABELS[stage]} ({stageCounts[stage] ?? 0})
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <p className="note">
          {rows.length === 0
            ? "No contacts yet. Add someone in the Person tab to start tracking."
            : "No contacts match that search and stage filter."}
        </p>
      ) : (
        <ul className="tracker-list">
          {filtered.map((row) => (
            <li key={row.id} className="card tracker-row">
              <div className="tracker-row-top">
                <button
                  type="button"
                  className="tracker-open"
                  onClick={() => onSelectId(row.id)}
                >
                  <strong>{row.name || "Unnamed person"}</strong>
                  <span className="note">
                    {row.company || row.role || "No company"} · {channelName(row.channel)} ·{" "}
                    {formatShortDate(row.lastContactAt)}
                  </span>
                </button>
                <div className="tracker-badges">
                  <span className={`stage-badge stage-${row.stage}`}>{STAGE_LABELS[row.stage]}</span>
                  {row.doNotContact && <span className="dnc-badge">DNC</span>}
                </div>
              </div>

              {row.latestNote && <p className="note tracker-row-note">{row.latestNote}</p>}

              <div className="tracker-row-actions">
                <button
                  type="button"
                  className="quiet"
                  onClick={() => {
                    setExpandedRow(expandedRow === row.id ? null : row.id);
                    setRowNote("");
                  }}
                >
                  {expandedRow === row.id ? "Close" : "Update stage"}
                </button>
                <button type="button" className="quiet" onClick={() => onSelectId(row.id)}>
                  Details
                </button>
              </div>

              {expandedRow === row.id && (
                <div className="confirm-box">
                  <input
                    type="text"
                    aria-label="Optional note"
                    placeholder="Optional note…"
                    maxLength={MAX_EVENT_NOTE_LENGTH}
                    value={rowNote}
                    onChange={(event) => setRowNote(event.target.value)}
                  />
                  <div className="quick" role="group" aria-label={`Update stage for ${row.name}`}>
                    {EVENT_KINDS.map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        disabled={busy}
                        onClick={() => void recordStage(row.id, row.name, kind, rowNote)}
                      >
                        {STAGE_LABELS[kind]}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
