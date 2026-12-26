/** Splits a paste into samples wherever a line contains only `---`. */
export function splitSamples(paste: string): string[] {
  return paste
    .split(/^[ \t]*---[ \t]*\r?$/m)
    .map((text) => text.trim())
    .filter(Boolean);
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
// In order: international with a +, 10 digits with an optional leading 1, and short 555-1234 numbers.
const PHONE =
  /(?<![\w-])(?:\+\d[\d\s().-]{6,16}\d|(?:1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}|\d{3}[.-]\d{4})(?![\w-])/g;

export const findContactDetails = (text: string): string[] => [
  ...new Set([...(text.match(EMAIL) ?? []), ...(text.match(PHONE) ?? [])]),
];

export const removeContactDetails = (text: string): string =>
  text.replace(EMAIL, "[email]").replace(PHONE, "[phone]");
