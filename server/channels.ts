export const CHANNELS = ["email", "linkedin_note", "linkedin_message"] as const;
export type Channel = (typeof CHANNELS)[number];
export const CHANNEL_LABELS: Record<Channel, string> = {
  email: "Email",
  linkedin_note: "LinkedIn connection note",
  linkedin_message: "LinkedIn message",
};
