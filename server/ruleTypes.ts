// Shared by the server and the screen, so nothing here may use Node or the database.
import type { Channel } from "./channels.ts";
import type { Section } from "./profileTypes.ts";

/** A similar edit must appear in this many different messages before it's worth a rule. */
export const MIN_RULE_MESSAGES = 3;
export const MAX_RULE_LENGTH = 500;

export type RuleStatus = "proposed" | "active" | "off" | "rejected";
/** One edit. An empty side means words were only added or only removed. */
export type RuleExample = { eventId: number; name: string; channel: Channel; before: string; after: string };
export type Rule = {
  id: number;
  section: Section;
  /** Null means everywhere. */
  channel: Channel | null;
  text: string;
  status: RuleStatus;
  examples: RuleExample[];
};
/** The first draft of a message beside what the user sent. */
export type Change = { eventId: number; name: string; channel: Channel; first: string; sent: string };
export type RuleState = {
  rules: Rule[];
  /** Newest first. */
  changes: Change[];
  /** Changed messages sent since the last look. */
  fresh: number;
};
