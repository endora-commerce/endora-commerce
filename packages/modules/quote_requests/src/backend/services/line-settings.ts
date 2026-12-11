/**
 * `specs/208-quote-line-editing/` (data-model §1.5; Q-11, Q-17) — how the two line settings read.
 * Both hold catalogue attribute **keys** and are read platform-wide only (N-03). Pure, so the
 * readers in `index.ts` stay one line each and a stored value of the wrong shape degrades to
 * "nothing chosen" instead of failing the quote screens.
 */

/**
 * `quote_requests.line_attribute_columns` — the keys in the stored order. Anything that is not a
 * list reads as no columns; an entry that is not a non-empty string, or repeats an earlier one, is
 * left out. Whether a key still names an attribute is the consumer's question.
 */
export function lineAttributeColumnsFromSetting(stored: unknown): string[] {
  if (!Array.isArray(stored)) return [];
  const keys: string[] = [];
  for (const entry of stored) {
    if (typeof entry === 'string' && entry !== '' && !keys.includes(entry)) keys.push(entry);
  }
  return keys;
}

/** `quote_requests.kind_attribute` — the stored key, `''` (no summary) for anything else. */
export function kindAttributeFromSetting(stored: unknown): string {
  return typeof stored === 'string' ? stored : '';
}
