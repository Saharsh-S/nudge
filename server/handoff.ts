// Shared by the server and the screen, so nothing here may use Node or the database.

export const GMAIL_COMPOSE_BASE = "https://mail.google.com/mail/?view=cm&fs=1";
/** Safe URL budget across browsers, Gmail redirects, and OS shell handlers (Mac/Windows). */
export const MAX_GMAIL_URL_LENGTH = 1800;

export const DEFAULT_LINKEDIN_MONTHLY_LIMIT = 5;
export const MIN_LINKEDIN_MONTHLY_LIMIT = 0;
export const MAX_LINKEDIN_MONTHLY_LIMIT = 100;

export type HandoffVia = "gmail" | "linkedin";

export type LinkedinNoteUsage = {
  /** Calendar month in YYYY-MM format (UTC). */
  month: string;
  /** Number of confirmed-sent LinkedIn connection notes in this month. */
  used: number;
  /** User-adjustable monthly limit (defaults to 5). */
  limit: number;
};

export type GmailComposeResult = {
  url: string;
  /** True when the full message didn't fit in a URL, so Gmail opens without body and the user pastes. */
  tooLong: boolean;
};

/**
 * Builds a Gmail compose URL that preserves line breaks, emoji, and symbols intact.
 * If the encoded link would exceed `maxLength`, falls back to opening Gmail without the body
 * so the user can paste the already-copied message.
 */
export function buildGmailComposeUrl({
  to = "",
  subject = "",
  body = "",
  maxLength = MAX_GMAIL_URL_LENGTH,
}: {
  to?: string;
  subject?: string;
  body?: string;
  maxLength?: number;
}): GmailComposeResult {
  const cleanTo = to.trim();
  const cleanSubject = subject.trim();
  const normalizedBody = body.replace(/\r\n?/g, "\n");

  const encodePart = (key: string, value: string) => (value ? `&${key}=${encodeURIComponent(value)}` : "");
  const headerPart = encodePart("to", cleanTo) + encodePart("su", cleanSubject);
  const bodyPart = encodePart("body", normalizedBody);

  const fullUrl = GMAIL_COMPOSE_BASE + headerPart + bodyPart;
  if (fullUrl.length <= maxLength) {
    return { url: fullUrl, tooLong: false };
  }

  const headerOnly = GMAIL_COMPOSE_BASE + headerPart;
  if (headerOnly.length <= maxLength) {
    return { url: headerOnly, tooLong: true };
  }

  const toOnly = GMAIL_COMPOSE_BASE + encodePart("to", cleanTo);
  return { url: toOnly.length <= maxLength ? toOnly : GMAIL_COMPOSE_BASE, tooLong: true };
}

/** Returns YYYY-MM for the given UTC date (used for monthly LinkedIn note counts). */
export function monthKey(date: Date = new Date()): string {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${yyyy}-${mm}`;
}
