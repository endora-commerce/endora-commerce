import { ERROR_CODES } from '@endora-commerce/contracts';
import { ApiError } from './api-client.js';

/**
 * `specs/202-product-visibility-rules/` (FR-037, FR-039, FR-041) — what a screen needs from the
 * order and quote line refusal, `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`.
 *
 * - `message` is the envelope's sentence, already in the operator's language. The screen shows
 *   it as it is, once; it names no product, category or price (TM-15), and the screen adds none.
 * - `lineIndexes` are the lines the refusal names, `details: [{ path: 'items.<i>' }]`: `i` is the
 *   index in the `items` array **the screen sent**, not in whatever order it holds its lines in.
 *   A screen keeps the keys of the lines it sent and maps each index back through them.
 *
 * Read in one place for the order create, quote create and quote detail screens (Principle IX), as
 * `customFieldErrorsOf` is for `CUSTOM_FIELD_VALUE_INVALID`. A detail that is not such a path is
 * ignored; a refusal naming no line it can place still carries its sentence.
 */
export interface ProductVisibilityLineRefusal {
  message: string;
  /** Distinct, in the order the refusal names them. */
  lineIndexes: number[];
}

const ITEM_PATH = /^items\.(0|[1-9]\d{0,5})$/;

/** The refusal `error` carries, or `null` for any other failure (another code, no envelope). */
export function productVisibilityLineRefusalOf(error: unknown): ProductVisibilityLineRefusal | null {
  if (!(error instanceof ApiError)) return null;
  const { code, message, details } = error.envelope.error;
  if (code !== ERROR_CODES.PRODUCT_NOT_IN_VISIBILITY_CATEGORY) return null;
  const lineIndexes: number[] = [];
  if (Array.isArray(details)) {
    for (const entry of details as unknown[]) {
      if (typeof entry !== 'object' || entry === null) continue;
      const path = (entry as { path?: unknown }).path;
      const match = typeof path === 'string' ? ITEM_PATH.exec(path) : null;
      if (!match) continue;
      const index = Number(match[1]);
      if (!lineIndexes.includes(index)) lineIndexes.push(index);
    }
  }
  return { message, lineIndexes };
}

/**
 * The keys of the lines a refusal names, given the keys of the lines the screen sent, in the
 * order it sent them. An index past the end names nothing.
 */
export function refusedLineKeys(refusal: ProductVisibilityLineRefusal, sentKeys: readonly string[]): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const index of refusal.lineIndexes) {
    const key = sentKeys[index];
    if (key !== undefined) keys.add(key);
  }
  return keys;
}
