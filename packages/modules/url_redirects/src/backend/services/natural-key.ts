import { createHash } from 'node:crypto';

/** The parts of a rule's natural key (`specs/213-url-redirects/data-model.md` §1). */
export interface NaturalKeyParts {
  readonly salesChannelId: string | null;
  readonly languageCode: string | null;
  readonly matchType: string;
  /** Normalised and case-folded. */
  readonly sourcePath: string;
  readonly sourceQueryKey: string;
}

/**
 * sha256 (hex) of the canonical natural key. The init migration's `check` recomputes exactly this
 * in SQL, so the two must not drift: the parts are joined with a newline — PostgreSQL `text`
 * cannot hold the NUL the data model first named, and no part can hold a newline.
 */
export function naturalKeyHash(parts: NaturalKeyParts): string {
  const text = [parts.salesChannelId ?? '*', parts.languageCode ?? '', parts.matchType, parts.sourcePath, parts.sourceQueryKey].join('\n');
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
