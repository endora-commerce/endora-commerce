import { pickLocalized } from '@endora-commerce/contracts';

/**
 * Issue #2602 — the entry of `language` out of a per-language map whose values
 * are not strings: a block's or a template's Puck trees keyed by language tag,
 * as the e-mail and page builders preview them on the canvas.
 *
 * The order is `pickLocalized`'s (`@endora-commerce/contracts`), applied to the
 * keys that hold an entry:
 *   1. the exact tag;
 *   2. a tag of the same primary language (`de` → `de-DE`, `de-AT` → `de`);
 *   3. `en-US`, then `en`;
 *   4. any entry;
 *   5. `null`.
 *
 * Only an object counts as an entry: `null`, `undefined` and scalar values are
 * skipped. With no `language`, the order starts at `en-US`.
 */
export function pickLocalizedEntry<T>(
  entries: Readonly<Record<string, T | null | undefined>>,
  language: string | null | undefined,
): T | null {
  const present: Record<string, string> = {};
  for (const [tag, entry] of Object.entries(entries)) {
    if (entry !== null && typeof entry === 'object') present[tag] = tag;
  }
  const tag = pickLocalized(present, language);
  return tag ? (entries[tag] as T) : null;
}
