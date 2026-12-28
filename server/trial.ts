import type { DatabaseSync } from "node:sqlite";
import type { UsageEntry } from "./ai/client.ts";
import type { Channel } from "./channels.ts";
import { transaction } from "./db.ts";
import type { DraftKind, DraftText } from "./draftTypes.ts";
import {
  estimateCostUsd,
  medianMinutes,
  type Rating,
  RATINGS,
  type Reason,
  REASONS,
  type SentRecord,
  TRIAL_GOAL,
  type TrialMessageRow,
  type TrialSummary,
} from "./trialTypes.ts";

function parseReasons(raw: string): Reason[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const allowed = new Set<string>(REASONS);
    return [...new Set(parsed.filter((item): item is Reason => typeof item === "string" && allowed.has(item)))];
  } catch {
    return [];
  }
}

function parseRating(raw: unknown): Rating | null {
  if (typeof raw !== "string") return null;
  return (RATINGS as readonly string[]).includes(raw) ? (raw as Rating) : null;
}

/** Saves token counts for a single completed AI call (never message text). */
export function recordAiUsage(db: DatabaseSync, entry: UsageEntry): void {
  try {
    db.prepare(
      `INSERT INTO ai_usage (provider, model, task, input_tokens, output_tokens)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      entry.provider,
      entry.model,
      entry.task,
      Math.max(0, Math.floor(entry.inputTokens)),
      Math.max(0, Math.floor(entry.outputTokens)),
    );
  } catch {
    // Database may be closed in error/shutdown tests; never break an AI reply.
  }
}

export function readUsualMinutes(db: DatabaseSync): number | null {
  const row = db.prepare("SELECT value FROM app_info WHERE key = 'usual_minutes'").get();
  if (!row) return null;
  const parsed = Number(row.value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function saveUsualMinutes(db: DatabaseSync, minutes: number): void {
  const clean = Math.round(minutes * 10) / 10;
  db.prepare("INSERT INTO app_info VALUES ('usual_minutes', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(
    String(clean),
  );
}

/** Reads the latest 'sent' event recorded for a draft, if any. */
export function readDraftSent(db: DatabaseSync, draftId: number): SentRecord | null {
  const row = db
    .prepare(
      `SELECT id AS eventId, created_at AS sentAt, active_seconds AS activeSeconds, rating, reasons, sample_id AS sampleId
       FROM events WHERE draft_id = ? AND kind = 'sent' ORDER BY id DESC LIMIT 1`,
    )
    .get(draftId) as
    | { eventId: number; sentAt: string; activeSeconds: number; rating: string | null; reasons: string; sampleId: number | null }
    | undefined;
  if (!row) return null;
  return {
    eventId: Number(row.eventId),
    sentAt: row.sentAt,
    activeSeconds: Number(row.activeSeconds),
    rating: parseRating(row.rating),
    reasons: parseReasons(row.reasons),
    savedAsSample: row.sampleId !== null,
  };
}

/**
 * Marks a draft as sent, saving the final subject/body and active time on both `drafts` and `events`.
 * Calling again on an already-sent draft updates its final snapshot without creating a duplicate sent count.
 */
export function markDraftSent(
  db: DatabaseSync,
  draftId: number,
  finalText: DraftText,
  extraSeconds = 0,
): (SentRecord & { usualMinutes: number | null }) | null {
  return transaction(db, () => {
    const draft = db
      .prepare("SELECT id, prospect_id AS prospectId, channel, kind, active_seconds AS activeSeconds FROM drafts WHERE id = ?")
      .get(draftId) as { id: number; prospectId: number; channel: Channel; kind: DraftKind; activeSeconds: number } | undefined;
    if (!draft) return null;

    const now = new Date().toISOString();
    const totalSeconds = Math.max(0, Number(draft.activeSeconds) + Math.max(0, Math.floor(extraSeconds)));
    const subject = draft.channel === "email" ? finalText.subject : "";
    const body = finalText.body;

    db.prepare(
      `UPDATE drafts
       SET subject = ?, body = ?, final_subject = ?, final_body = ?,
           active_seconds = ?, sent_at = COALESCE(sent_at, ?),
           handed_off_at = NULL, handed_off_via = '', updated_at = ?
       WHERE id = ?`,
    ).run(subject, body, subject, body, totalSeconds, now, now, draftId);

    const existing = db
      .prepare("SELECT id, created_at AS sentAt, rating, reasons, sample_id AS sampleId FROM events WHERE draft_id = ? AND kind = 'sent' ORDER BY id DESC LIMIT 1")
      .get(draftId) as { id: number; sentAt: string; rating: string | null; reasons: string; sampleId: number | null } | undefined;

    let eventId: number;
    let sentAt: string;
    let rating: Rating | null = null;
    let reasons: Reason[] = [];

    if (existing) {
      eventId = Number(existing.id);
      sentAt = existing.sentAt;
      rating = parseRating(existing.rating);
      reasons = parseReasons(existing.reasons);
      db.prepare("UPDATE events SET final_subject = ?, final_body = ?, active_seconds = ? WHERE id = ?").run(
        subject,
        body,
        totalSeconds,
        eventId,
      );
    } else {
      eventId = Number(
        db
          .prepare(
            `INSERT INTO events (prospect_id, draft_id, kind, draft_kind, channel, final_subject, final_body, active_seconds, created_at)
             VALUES (?, ?, 'sent', ?, ?, ?, ?, ?, ?)`,
          )
          .run(draft.prospectId, draftId, draft.kind, draft.channel, subject, body, totalSeconds, now).lastInsertRowid,
      );
      sentAt = now;
    }

    return {
      eventId,
      sentAt,
      activeSeconds: totalSeconds,
      rating,
      reasons,
      savedAsSample: existing != null && existing.sampleId !== null,
      usualMinutes: readUsualMinutes(db),
    };
  });
}

/** Saves the user's rating and optional reasons for a sent message event. */
export function saveTrialFeedback(
  db: DatabaseSync,
  eventId: number,
  rating: Rating,
  reasons: Reason[],
): SentRecord | null {
  const uniqueReasons = [...new Set(reasons)];
  const { changes } = db
    .prepare("UPDATE events SET rating = ?, reasons = ? WHERE id = ? AND kind = 'sent'")
    .run(rating, JSON.stringify(uniqueReasons), eventId);
  if (changes === 0) return null;
  const row = db
    .prepare(
      `SELECT id AS eventId, created_at AS sentAt, active_seconds AS activeSeconds, rating, reasons, sample_id AS sampleId
       FROM events WHERE id = ?`,
    )
    .get(eventId) as { eventId: number; sentAt: string; activeSeconds: number; rating: string | null; reasons: string; sampleId: number | null };
  return {
    eventId: Number(row.eventId),
    sentAt: row.sentAt,
    activeSeconds: Number(row.activeSeconds),
    rating: parseRating(row.rating),
    reasons: parseReasons(row.reasons),
    savedAsSample: row.sampleId !== null,
  };
}

/** Aggregates all saved sent messages and AI token usage for the 20-message trial page. */
export function readTrialSummary(db: DatabaseSync): TrialSummary {
  const rows = db
    .prepare(
      `SELECT e.id AS eventId, COALESCE(p.name, '') AS prospectName, e.channel,
              e.active_seconds AS activeSeconds, e.rating, e.reasons, e.created_at AS sentAt
       FROM events e
       LEFT JOIN prospects p ON p.id = e.prospect_id
       WHERE e.kind = 'sent'
       ORDER BY e.id DESC`,
    )
    .all() as {
    eventId: number;
    prospectName: string;
    channel: Channel;
    activeSeconds: number;
    rating: string | null;
    reasons: string;
    sentAt: string;
  }[];

  const ratings: Record<Rating, number> = { sounds_like_me: 0, close: 0, not_me: 0 };
  const reasonCounts = new Map<Reason, number>();
  const secondsList: number[] = [];
  let ratedCount = 0;

  const messages: TrialMessageRow[] = rows.map((row) => {
    const rating = parseRating(row.rating);
    const reasons = parseReasons(row.reasons);
    const activeSeconds = Number(row.activeSeconds);
    secondsList.push(activeSeconds);
    if (rating) {
      ratings[rating]++;
      ratedCount++;
    }
    for (const reason of reasons) {
      reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
    }
    return {
      eventId: Number(row.eventId),
      prospectName: row.prospectName,
      channel: row.channel,
      activeSeconds,
      rating,
      reasons,
      sentAt: row.sentAt,
    };
  });

  const commonReasons = [...reasonCounts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason));

  const usageRows = db
    .prepare(
      `SELECT model, SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens
       FROM ai_usage GROUP BY model`,
    )
    .all() as { model: string; inputTokens: number; outputTokens: number }[];

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let estimatedCostUsd = 0;
  for (const u of usageRows) {
    const inp = Number(u.inputTokens ?? 0);
    const out = Number(u.outputTokens ?? 0);
    totalInputTokens += inp;
    totalOutputTokens += out;
    estimatedCostUsd += estimateCostUsd(u.model, inp, out);
  }

  return {
    goal: TRIAL_GOAL,
    sentCount: messages.length,
    ratedCount,
    medianActiveMinutes: medianMinutes(secondsList),
    usualMinutes: readUsualMinutes(db),
    ratings,
    commonReasons,
    estimatedCostUsd: Math.round(estimatedCostUsd * 10000) / 10000,
    totalInputTokens,
    totalOutputTokens,
    messages,
  };
}
