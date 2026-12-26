/** Ignores differences in spacing and curly punctuation, but nothing else. */
const normalize = (text: string) =>
  text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();

/** True only if the quote really appears in the source text. */
export function containsQuote(source: string, quote: string): boolean {
  const wanted = normalize(quote);
  return wanted !== "" && normalize(source).includes(wanted);
}
