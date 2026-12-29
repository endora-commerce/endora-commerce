import { isDeepStrictEqual } from 'node:util';
import type { ShortenedHistoryValue } from '@endora-commerce/contracts';

/** The longest text a value store keeps of one value, in characters. */
export const RECORD_VALUE_TEXT_MAX = 500;
/** The most entries a value store keeps of one list. */
export const RECORD_VALUE_LIST_MAX = 50;

function shortenedText(value: string): string | ShortenedHistoryValue {
  if (value.length <= RECORD_VALUE_TEXT_MAX) return value;
  // Never between the halves of a surrogate pair: PostgreSQL refuses a lone one in `jsonb`.
  const cut = value.slice(0, RECORD_VALUE_TEXT_MAX).replace(/[\uD800-\uDBFF]$/, '');
  return { shortened: true, value: cut };
}

function isScalar(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/**
 * A value as a row keeps it: a text past {@link RECORD_VALUE_TEXT_MAX} and a list
 * past {@link RECORD_VALUE_LIST_MAX} shortened and marked so; `undefined` for a
 * value the store does not keep — anything that is neither a scalar nor a list
 * of scalars, which is a Page Builder document. The entry goes on naming that
 * field, so the history says it changed and shows no content.
 */
function storable(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return shortenedText(value);
  if (isScalar(value)) return value;
  if (!Array.isArray(value) || !value.every(isScalar)) return undefined;
  const items = value.slice(0, RECORD_VALUE_LIST_MAX).map((item) => {
    const kept = typeof item === 'string' ? shortenedText(item) : item;
    return typeof kept === 'object' ? { cut: true, item: kept.value } : { cut: false, item: kept };
  });
  const list = items.map(({ item }) => item) as Array<string | number | boolean>;
  const shortened = value.length > RECORD_VALUE_LIST_MAX || items.some(({ cut }) => cut);
  return shortened ? ({ shortened: true, value: list } satisfies ShortenedHistoryValue) : list;
}

/**
 * Both sides of what differs between two sets of values, as a module's value store keeps them
 * (`specs/conventions/audit-state.md` §3); a key neither side can tell apart is left out. Sorted by
 * key. The entry names every changed field, so the history still says that such a one changed.
 */
export function changedRecordValues(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const out: { before: Record<string, unknown>; after: Record<string, unknown> } = { before: {}, after: {} };
  for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const was = before[key] ?? null;
    const is = after[key] ?? null;
    if (isDeepStrictEqual(was, is)) continue;
    const kept = { was: storable(was), is: storable(is) };
    // Not kept at all, or the difference is past the cut: the name says it changed.
    if (kept.was === undefined || kept.is === undefined || isDeepStrictEqual(kept.was, kept.is)) continue;
    out.before[key] = kept.was;
    out.after[key] = kept.is;
  }
  return out;
}
