// Shared by the server and the screen, so nothing here may use Node or the database.

/** How many web searches one person can ever use, and how many of them at a time. */
export const MAX_SEARCHES = 9;
export const SEARCHES_PER_RUN = 3;

export const FINDING_KINDS = ["company_page", "talk", "article", "paper", "project"] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];
export const FINDING_LABELS: Record<FindingKind, string> = {
  company_page: "Company page",
  talk: "Talk",
  article: "Article",
  paper: "Paper",
  project: "Project",
};

export type Finding = {
  id: number;
  kind: FindingKind;
  url: string;
  title: string;
  /** As the page or the search gave it, or empty. */
  date: string;
  quote: string;
  /** The words on the page that say who it's about. */
  identityQuote: string;
  /** False until the user confirms it's the same person. */
  sure: boolean;
  status: "waiting" | "approved" | "rejected";
};
export type Research = {
  left: number;
  /** An estimate, in US dollars. */
  dollars: number;
  /** True if a search was stopped, so its cost isn't in `dollars`. */
  stopped: boolean;
};
/** `unproven` were left out, because the page didn't back them up. */
export type ResearchReply = { type: "done"; added: number; unproven: number };

/** Opens the page at the quote in browsers that can. Others just open the page. */
export function linkToQuote({ url, quote }: Pick<Finding, "url" | "quote">): string {
  const encode = (words: string[]) => encodeURIComponent(words.join(" ")).replaceAll("-", "%2D");
  const words = quote.trim().split(/\s+/);
  const text = words.length <= 8 ? encode(words) : `${encode(words.slice(0, 4))},${encode(words.slice(-4))}`;
  return `${url}#:~:text=${text}`;
}
