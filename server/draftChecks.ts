// Shared by the server and the screen, so nothing here may use Node or the database.
import type { Channel } from "./channels.ts";
import type { DraftKind, DraftText } from "./draftTypes.ts";
import { containsQuote } from "./quotes.ts";

export type AvoidRule = { channel: Channel | null; text: string };

export type TextHighlight = {
  field: "body" | "subject";
  start: number;
  end: number;
  text: string;
};

export type CheckKind =
  | "length"
  | "placeholder"
  | "wrong_name"
  | "missing_ask"
  | "too_many_asks"
  | "avoid"
  | "pressure"
  | "repeat";

export type DraftIssue = {
  id: string;
  kind: CheckKind;
  message: string;
  highlight?: TextHighlight;
  /** Instruction passed to Spec 09's rewrite when the user clicks "Fix this". */
  fixInstruction?: string;
};

export type RawFactClaim = {
  excerpt: string;
  about: "person" | "user" | "both";
  supported: boolean;
  quote: string;
  aboutMeQuote?: string;
  note: string;
};

export type FactClaim = RawFactClaim & {
  id: string;
  highlight?: TextHighlight;
  fixInstruction?: string;
};

export type FactCheckResult = {
  claims: FactClaim[];
};

export type FactSources = {
  personText: string;
  aboutMe: string;
  userReasons: string;
};

export type CheckInput = {
  channel: Channel;
  draft: DraftText;
  noteLimit: number;
  personName: string;
  avoid: AvoidRule[];
  kind?: DraftKind;
  /** Messages already sent to this person, oldest first. */
  alreadySent?: DraftText[];
};

const EMAIL_SOFT_MAX_WORDS = 150;
const MESSAGE_SOFT_MAX_WORDS = 90;

const GREETING_WORDS = /^(?:hey|hi|hello|dear|good\s+(?:morning|afternoon|evening))\s+/i;
const TITLE_PREFIX = /^(?:dr|prof|professor|mr|mrs|ms|mx)\.?\s+/i;
const PLACEHOLDER_RE =
  /\[(?![0-9]+\])[^\]]{1,40}\]|\{\{?[^}]{1,40}\}\}?|<(?:name|first\s*name|last\s*name|company|role|title|topic|project|school|your\s*name|insert[^>]*)>|\b(?:TBD|TODO|TK|XXX)\b|\bINSERT\s+[A-Z0-9 _-]{2,30}\b/g;

const PLEASANTRY_Q = /^(?:how\s+(?:are\s+you|have\s+you\s+been|is\s+(?:it|everything|your\s+week)\s+going)|hope\s+you(?:'re|\s+are)\s+well)\??$/i;

const ASK_PHRASE_RE =
  /\b(?:would\s+love\s+to\s+(?:chat|connect|talk|catch\s+up|grab|meet)|open\s+to\s+(?:a\s+)?(?:quick\s+|short\s+|brief\s+)?(?:\d+[- ]?min(?:ute)?\s+)?(?:chat|call|coffee|conversation|connect)|up\s+for\s+(?:a\s+)?(?:quick\s+|short\s+|brief\s+)?(?:\d+[- ]?min(?:ute)?\s+)?(?:chat|call|coffee|conversation)|could\s+(?:we|i|you)\s+(?:chat|connect|talk|meet|grab|schedule|set\s+up|ask|review|introduce|share|send)|would\s+you\s+(?:be\s+open|mind|have\s+(?:10|15|20|a\s+few)\s+min|have\s+time)|let\s+me\s+know\s+if\s+you(?:'d|\s+would|\s+have)|free\s+for\s+(?:a\s+)?(?:quick\s+|short\s+)?(?:\d+[- ]?min(?:ute)?\s+)?(?:chat|call|coffee)|grab\s+(?:a\s+)?(?:quick\s+)?coffee|15[- ]?min(?:ute)?\s+(?:chat|call|coffee)|quick\s+(?:chat|call)|short\s+(?:chat|call))\b/i;

const SIGN_OFF_RE = /^(?:thanks|thank\s+you|best|cheers|warmly|regards|sincerely|all\s+the\s+best|talk\s+soon|take\s+care)[,!]?$/i;

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function countWords(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

type Span = { start: number; end: number; text: string };

/** Splits body text into non-empty sentence-like spans with exact character offsets. */
function splitSentencesWithOffsets(body: string): Span[] {
  const spans: Span[] = [];
  const re = /[^\n.!?]+(?:[.!?]+|$)/g;
  for (const match of body.matchAll(re)) {
    const raw = match[0];
    const lead = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const start = match.index + lead;
    spans.push({ start, end: start + trimmed.length, text: trimmed });
  }
  return spans;
}

/** Finds an exact or whitespace/quote-tolerant span for `excerpt` inside `draft`. */
export function locateExcerpt(draft: DraftText, excerpt: string): TextHighlight | undefined {
  const needle = excerpt.trim();
  if (!needle) return undefined;

  for (const field of ["body", "subject"] as const) {
    const hay = draft[field];
    if (!hay) continue;

    // 1. Exact match
    const exact = hay.indexOf(needle);
    if (exact >= 0) return { field, start: exact, end: exact + needle.length, text: hay.slice(exact, exact + needle.length) };

    // 2. Case-insensitive exact match
    const lower = hay.toLowerCase().indexOf(needle.toLowerCase());
    if (lower >= 0) return { field, start: lower, end: lower + needle.length, text: hay.slice(lower, lower + needle.length) };

    // 3. Flexible whitespace / curly-quote regex match
    const pattern = escapeRegex(
      needle
        .replace(/[‘’]/g, "'")
        .replace(/[“”]/g, '"'),
    )
      .replace(/\\ /g, "\\s+")
      .replace(/'/g, "['‘’]")
      .replace(/"/g, '["“”]');
    const flex = new RegExp(pattern, "i").exec(hay);
    if (flex) return { field, start: flex.index, end: flex.index + flex[0].length, text: flex[0] };
  }
  return undefined;
}

function checkLength(channel: Channel, draft: DraftText, noteLimit: number): DraftIssue[] {
  const issues: DraftIssue[] = [];
  const body = draft.body;
  if (!body.trim()) return issues;

  if (channel === "linkedin_note") {
    if (body.length > noteLimit) {
      const over = body.length - noteLimit;
      issues.push({
        id: "length-note",
        kind: "length",
        message: `Over the ${noteLimit}-character LinkedIn note limit by ${over} ${over === 1 ? "character" : "characters"} (${body.length} of ${noteLimit}).`,
        highlight: { field: "body", start: noteLimit, end: body.length, text: body.slice(noteLimit) },
        fixInstruction: `Shorten this so the whole LinkedIn note fits under ${noteLimit} characters including spaces while keeping the reason and ask.`,
      });
    }
    return issues;
  }

  const words = countWords(body);
  if (channel === "linkedin_message" && words > MESSAGE_SOFT_MAX_WORDS) {
    issues.push({
      id: "length-message",
      kind: "length",
      message: `Long for a LinkedIn message (${words} words; aim for under 80).`,
      fixInstruction: "Make this LinkedIn message tighter so it's under 80 words while keeping the reason and ask.",
    });
  } else if (channel === "email" && words > EMAIL_SOFT_MAX_WORDS) {
    issues.push({
      id: "length-email",
      kind: "length",
      message: `Long for an email (${words} words; aim for about 75–125).`,
      fixInstruction: "Tighten this email to around 75–125 words while keeping the specific reason and ask.",
    });
  }
  return issues;
}

function checkPlaceholders(draft: DraftText, channel: Channel): DraftIssue[] {
  const issues: DraftIssue[] = [];
  const fields: ("subject" | "body")[] = channel === "email" ? ["subject", "body"] : ["body"];
  for (const field of fields) {
    const text = draft[field];
    if (!text) continue;
    for (const match of text.matchAll(PLACEHOLDER_RE)) {
      const token = match[0];
      const start = match.index;
      issues.push({
        id: `placeholder-${field}-${start}`,
        kind: "placeholder",
        message: `Leftover placeholder: ${token}`,
        highlight: { field, start, end: start + token.length, text: token },
        fixInstruction: `Replace the placeholder ${token} using only real saved facts, or remove it cleanly.`,
      });
    }
  }
  return issues;
}

function normalizeNameTokens(name: string): string[] {
  return name
    .replace(TITLE_PREFIX, "")
    .toLowerCase()
    .split(/[\s,.-]+/)
    .filter((t) => t.length >= 2);
}

function checkWrongName(draft: DraftText, personName: string): DraftIssue[] {
  const expected = personName.trim();
  if (!expected || !draft.body.trim()) return [];
  const expectedTokens = normalizeNameTokens(expected);
  if (expectedTokens.length === 0) return [];
  const firstExpected = expected.replace(TITLE_PREFIX, "").trim().split(/\s+/)[0] ?? expected;

  const firstLineMatch = /^\s*([^\n]+)/.exec(draft.body);
  if (!firstLineMatch) return [];
  const line = firstLineMatch[1]!;
  const lineOffset = firstLineMatch.index + (firstLineMatch[0].length - line.length);

  // Match greetings like "Hey Bob,", "Hi Dr. Patel —", "Dear Sarah:", or standalone "Bob,"
  const greeting = /^(?:(?:hey|hi|hello|dear|good\s+(?:morning|afternoon|evening))\s+)((?:(?:dr|prof|professor|mr|mrs|ms|mx)\.?\s+)?[A-Z][A-Za-z'’-]+(?:\s+[A-Z][A-Za-z'’-]+)?)(?=\s*[,!—–:-]|\s*$)/i.exec(
    line,
  );
  const bare = !greeting ? /^([A-Z][A-Za-z'’-]{1,24})(?=\s*[,!]\s*$)/.exec(line) : null;
  const hit = greeting ?? bare;
  if (!hit) return [];

  const addressed = hit[1]!.trim();
  // Avoid flagging common non-name openings after "Hi" like "Hi there" or "Hi all"
  if (/^(?:there|all|everyone|team|folks)$/i.test(addressed)) return [];

  const addressedTokens = normalizeNameTokens(addressed);
  const matches = addressedTokens.some((token) => expectedTokens.includes(token));
  if (matches) return [];

  const nameOffsetInLine = line.indexOf(addressed);
  const start = lineOffset + nameOffsetInLine;
  return [
    {
      id: "wrong-name",
      kind: "wrong_name",
      message: `Addressed to "${addressed}", but this person is ${expected}.`,
      highlight: { field: "body", start, end: start + addressed.length, text: addressed },
      fixInstruction: `Replace the wrong name "${addressed}" with "${firstExpected}" to match ${expected}.`,
    },
  ];
}

function isSignOffOrGreeting(sentence: string): boolean {
  const trimmed = sentence.trim();
  if (SIGN_OFF_RE.test(trimmed)) return true;
  if (GREETING_WORDS.test(trimmed) && countWords(trimmed) <= 4 && !trimmed.endsWith("?")) return true;
  return false;
}

function isAskSentence(sentence: string): boolean {
  const trimmed = sentence.trim();
  if (!trimmed) return false;
  const withoutGreeting = trimmed.replace(/^(?:hey|hi|hello|dear)\s+[^,!.?\n]{1,30}[,—–\-\s]+/i, "").trim();
  if (PLEASANTRY_Q.test(trimmed) || PLEASANTRY_Q.test(withoutGreeting)) return false;
  if (trimmed.endsWith("?")) return true;
  return ASK_PHRASE_RE.test(trimmed);
}

function checkAsks(draft: DraftText): DraftIssue[] {
  if (!draft.body.trim()) return [];
  const sentences = splitSentencesWithOffsets(draft.body);
  const asks = sentences.filter((s) => isAskSentence(s.text));

  if (asks.length === 0) {
    // Pick the last content sentence (skipping trailing sign-off lines like "Thanks,\nJo") so Fix this has a clean target.
    const content = sentences.filter((s) => !isSignOffOrGreeting(s.text));
    const target = content.at(-1) ?? sentences.at(-1);
    return [
      {
        id: "missing-ask",
        kind: "missing_ask",
        message: "No clear ask yet — add one easy ask, like a 15-minute chat.",
        ...(target && { highlight: { field: "body", ...target } }),
        fixInstruction: "Update this closing part to include one clear, easy ask (such as a 15-minute chat).",
      },
    ];
  }

  if (asks.length > 1) {
    const extra = asks[1]!;
    return [
      {
        id: "too-many-asks",
        kind: "too_many_asks",
        message: `More than one ask (${asks.length} found) — keep it to one easy ask.`,
        highlight: { field: "body", ...extra },
        fixInstruction: "Remove or fold this extra ask so the message makes only one simple ask.",
      },
    ];
  }

  return [];
}

type ParsedAvoid = { phrase: string; regex: RegExp; label: string };

/** Extracts matchable phrases or punctuation patterns from the user's avoid traits. */
export function parseAvoidRules(rules: AvoidRule[], channel: Channel): ParsedAvoid[] {
  const parsed: ParsedAvoid[] = [];
  const seen = new Set<string>();

  const add = (phrase: string, regex: RegExp, label = phrase) => {
    const key = label.toLowerCase();
    if (!phrase || seen.has(key)) return;
    seen.add(key);
    parsed.push({ phrase, regex, label });
  };

  for (const rule of rules) {
    if (rule.channel !== null && rule.channel !== channel) continue;
    const raw = rule.text.trim();
    if (!raw) continue;

    // Ignore the "open with 'Hey' instead" half when traits quote what the user prefers instead.
    const avoidSide = raw
      .replace(/[,;]\s*(?:open|start|use|write|say|prefer|stick)\b[^.]*$/i, "")
      .replace(/["“][^"”]{1,80}["”]\s+instead\b/gi, "")
      .split(/\b(?:instead|rather than|writes?\s+["“])/i)[0] ?? raw;

    // 1. Quoted phrases inside the avoid clause: Avoid "I hope this finds you well" or "touch base"
    let foundQuote = false;
    for (const m of avoidSide.matchAll(/["“]([^"”]{2,80})["”]/g)) {
      const phrase = m[1]!.trim();
      if (phrase.length < 2) continue;
      foundQuote = true;
      const flexible = escapeRegex(phrase).replace(/\\ /g, "\\s+").replace(/['’]/g, "['’]");
      const boundary = /^[A-Za-z0-9]/.test(phrase) && /[A-Za-z0-9]$/.test(phrase);
      add(phrase, new RegExp(boundary ? `\\b${flexible}\\b` : flexible, "i"));
    }
    if (foundQuote) continue;

    // 2. Punctuation avoid rules (e.g. "Avoid exclamation marks", "No em dashes")
    if (/\bexclamation\s+(?:mark|point)s?\b/i.test(avoidSide)) {
      add("!", /!/, "exclamation mark (!)");
      continue;
    }
    if (/\bem[- ]?dash(?:es)?\b/i.test(avoidSide)) {
      add("—", /—|--/, "em dash (—)");
      continue;
    }

    // Such as "Never open with I hope you're well", where what follows is always the exact words.
    const placed = /^(?:never|don['’]?t|do\s+not|avoid)\s+(?:open(?:ing)?|start(?:ing)?|begin(?:ning)?|end(?:ing)?|clos(?:e|ing)|sign(?:ing)?\s+off)\s+with\s+(.{2,50}?)[.!]?$/i.exec(avoidSide.trim());
    if (placed && !/^(?:a|an|any|the|your|formal|generic|long|exclamation|questions?|compliments?|flattery)\b/i.test(placed[1]!)) {
      const phrase = placed[1]!.trim();
      add(phrase, new RegExp(`\\b${escapeRegex(phrase).replace(/\\ /g, "\\s+").replace(/['’]/g, "['’]")}\\b`, "i"));
      continue;
    }

    // 3. Unquoted explicit phrase: "Avoid pick your brain", "Never use touch base", or bare "hope this finds you well"
    const stripped = avoidSide
      .replace(/^(?:you\s+)?(?:avoid|never\s+(?:use|say|write)|don't\s+(?:use|say|write)|do\s+not\s+(?:use|say|write)|no)\s+(?:using\s+|saying\s+|writing\s+|phrases?\s+like\s+)?/i, "")
      .replace(/[.!?]+$/, "")
      .trim();
    // Only treat as a literal phrase if it's concise and doesn't look like a broad descriptive sentence.
    if (
      stripped.length >= 3 &&
      stripped.length <= 50 &&
      !/^(?:you|i|we|formal|casual|long|short|generic|overly|too|excessive|buzzwords|cliches|slang|jargon)\b/i.test(stripped)
    ) {
      const flexible = escapeRegex(stripped).replace(/\\ /g, "\\s+");
      add(stripped, new RegExp(`\\b${flexible}\\b`, "i"));
    }
  }

  return parsed;
}

function checkAvoidList(draft: DraftText, channel: Channel, avoid: AvoidRule[]): DraftIssue[] {
  const rules = parseAvoidRules(avoid, channel);
  if (rules.length === 0) return [];

  const issues: DraftIssue[] = [];
  const fields: ("subject" | "body")[] = channel === "email" ? ["subject", "body"] : ["body"];
  for (const rule of rules) {
    for (const field of fields) {
      const text = draft[field];
      if (!text) continue;
      const match = rule.regex.exec(text);
      if (!match) continue;
      issues.push({
        id: `avoid-${field}-${match.index}-${rule.label.toLowerCase()}`,
        kind: "avoid",
        message: `Uses something on your avoid list: "${rule.label}".`,
        highlight: { field, start: match.index, end: match.index + match[0].length, text: match[0] },
        fixInstruction: `Rewrite this without using "${rule.label}" (which is on my avoid list).`,
      });
      break;
    }
  }
  return issues;
}

/** Phrases that chase, blame or fill space in a follow-up. */
const PRESSURE: RegExp[] = [
  /\b(?:just\s+)?bump(?:ing)?\s+(?:this|my|up)\b/i,
  /\b(?:just\s+)?(?:circling|circle|looping|loop)\s+back\b/i,
  /\bjust\s+(?:checking|following|wanted\s+to\s+(?:check|follow))\b/i,
  /\bchecking\s+in\b/i,
  /\bfollow(?:ing)?[- ]up\s+(?:on|with|to|about)\b/i,
  /\b(?:float(?:ing)?|push(?:ing)?|mov(?:e|ing))\s+this\s+(?:back\s+)?(?:to|up)\b/i,
  /\b(?:top|back\s+to\s+the\s+top)\s+of\s+your\s+inbox\b/i,
  /\bin\s+case\s+(?:you\s+missed|(?:it|this|my\s+\w+)\s+(?:got|was|slipped))\b/i,
  /\b(?:haven['’]?t|have\s+not|didn['’]?t|did\s+not|never)\s+(?:heard?|gott?en|get|received?)\s+(?:back|a\s+(?:reply|response)|from\s+you)\b/i,
  /\b(?:did|have)\s+you\s+(?:see|seen|get|gotten|read|receive|received)\s+(?:my|this|the)\b/i,
  /\b(?:still\s+waiting|(?:second|third|last|final)\s+(?:attempt|try|email|message))\b/i,
  /\bper\s+my\s+(?:last|previous|earlier)\b/i,
];

function checkPressure({ body }: DraftText): DraftIssue[] {
  return PRESSURE.flatMap((pattern) => {
    const match = pattern.exec(body);
    return match ? [match] : [];
  })
    .slice(0, 1)
    .map((match) => ({
      id: "pressure",
      kind: "pressure" as const,
      message: `"${match[0]}" can read as a nudge. Give them something new instead.`,
      highlight: { field: "body" as const, start: match.index, end: match.index + match[0].length, text: match[0] },
      fixInstruction: `Rewrite this without "${match[0]}", and without mentioning that they haven't answered.`,
    }));
}

const REPEAT_WORDS = 6;
const wordsOf = (text: string) => text.toLowerCase().replace(/[’']/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];

/** Flags a follow-up that isn't shorter than the first message, or reuses its wording. */
function checkAgainstSent(draft: DraftText, alreadySent: DraftText[]): DraftIssue[] {
  const issues: DraftIssue[] = [];
  const first = countWords(alreadySent[0]?.body ?? "");
  const words = countWords(draft.body);
  if (first > 0 && words >= first) {
    issues.push({
      id: "length-follow-up",
      kind: "length",
      message: `Not shorter than your first message (${words} words; that one had ${first}).`,
      fixInstruction: `Make this clearly shorter than ${first} words. Keep the ask.`,
    });
  }
  const runs = new Set(
    alreadySent.flatMap(({ body }) => {
      const all = wordsOf(body);
      return all.slice(0, Math.max(0, all.length - REPEAT_WORDS + 1)).map((_, i) => all.slice(i, i + REPEAT_WORDS).join(" "));
    }),
  );
  const repeated = splitSentencesWithOffsets(draft.body).find(({ text }) => {
    const all = wordsOf(text);
    return all.some((_, i) => i + REPEAT_WORDS <= all.length && runs.has(all.slice(i, i + REPEAT_WORDS).join(" ")));
  });
  if (repeated) {
    issues.push({
      id: "repeat",
      kind: "repeat",
      message: "You already said this in an earlier message.",
      highlight: { field: "body", ...repeated },
      fixInstruction: "Say this in a new way that doesn't repeat the earlier message.",
    });
  }
  return issues;
}

/** Runs all instant code checks on a draft. Safe to call on every keystroke. */
export function runInstantChecks({
  channel,
  draft,
  noteLimit,
  personName,
  avoid,
  kind = "first",
  alreadySent = [],
}: CheckInput): DraftIssue[] {
  if (!draft.body.trim() && !draft.subject.trim()) return [];
  return [
    ...checkLength(channel, draft, noteLimit),
    ...checkPlaceholders(draft, channel),
    ...checkWrongName(draft, personName),
    // Answers and thank-you notes don't need to ask for anything.
    ...(kind === "first" || kind === "follow_up" ? checkAsks(draft) : []),
    ...(kind === "follow_up" ? [...checkPressure(draft), ...checkAgainstSent(draft, alreadySent)] : []),
    ...checkAvoidList(draft, channel, avoid),
  ];
}

/**
 * Verifies Claude's fact-check claims against the real saved text.
 * Any claim marked supported whose quote doesn't truly appear in the appropriate saved source(s)
 * is downgraded to unsupported — including shared claims ("both") that only have proof on one side.
 */
export function verifyFactCheck(
  rawClaims: RawFactClaim[],
  draft: DraftText,
  sources: FactSources,
): FactCheckResult {
  const { personText, aboutMe, userReasons } = sources;
  const claims: FactClaim[] = [];

  rawClaims.forEach((raw, index) => {
    const excerpt = raw.excerpt.trim();
    if (!excerpt) return;

    const quote = raw.quote.trim();
    const aboutMeQuote = (raw.aboutMeQuote ?? "").trim();
    let reallySupported = false;
    let verifiedQuote = "";

    if (raw.supported && quote !== "") {
      if (raw.about === "person") {
        reallySupported = containsQuote(personText, quote) || containsQuote(userReasons, quote);
        verifiedQuote = quote;
      } else if (raw.about === "user") {
        reallySupported = containsQuote(aboutMe, quote) || containsQuote(userReasons, quote);
        verifiedQuote = quote;
      } else {
        // Shared connection ("both"): either the user explicitly typed it in userReasons,
        // or BOTH personText and aboutMe contain verified proof.
        if (containsQuote(userReasons, quote)) {
          reallySupported = true;
          verifiedQuote = quote;
        } else {
          const personOk = containsQuote(personText, quote);
          const userQ = aboutMeQuote || quote;
          const userOk = userQ !== "" && containsQuote(aboutMe, userQ);
          reallySupported = personOk && userOk;
          verifiedQuote = aboutMeQuote && aboutMeQuote !== quote ? `${quote} · ${aboutMeQuote}` : quote;
        }
      }
    }

    const highlight = locateExcerpt(draft, excerpt);
    const note = reallySupported
      ? raw.note.trim() || "Supported by your saved text."
      : raw.supported
        ? "Not supported — couldn't verify this in your saved text."
        : raw.note.trim() || "Not supported by the saved profile or About me.";

    claims.push({
      id: `claim-${index}`,
      excerpt,
      about: raw.about,
      supported: reallySupported,
      quote: reallySupported ? verifiedQuote : "",
      ...(reallySupported && aboutMeQuote && { aboutMeQuote }),
      note,
      ...(highlight && { highlight }),
      ...(!reallySupported && {
        fixInstruction: `Remove or rewrite this unsupported claim ("${excerpt}") so it only states facts from the saved reason and About me.`,
      }),
    });
  });

  return { claims };
}
