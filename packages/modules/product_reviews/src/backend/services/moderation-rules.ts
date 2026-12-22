import type { ProductReviewModerationMode } from '@endora-commerce/contracts';

/**
 * What holds a review for an operator, and the status a write starts it in
 * (`specs/215-product-reviews/` research R-6, data-model §1; FR-017).
 *
 * **Nothing here reads the rating** (FR-005, FR-094): {@link decideInitialStatus} takes the mode,
 * whether the review is verified and whether its text is held, and its input type has no rating, so
 * a decision about a review cannot come to depend on how many stars it gives. Nothing is rejected
 * automatically either: a blocked term or a link holds the review `pending` for an operator.
 */

/** Letters that do not decompose into a base letter and a mark, so NFD alone leaves them as they are. */
const FOLDED_LETTERS: Readonly<Record<string, string>> = { ł: 'l', đ: 'd', ø: 'o', ß: 'ss', æ: 'ae', œ: 'oe', ı: 'i' };

/** Lower case, without diacritics: `Głupi` and `glupi` are one word. */
function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[łđøßæœı]/g, (letter) => FOLDED_LETTERS[letter] ?? letter);
}

/** The words of a text: runs of letters and digits, folded. */
function words(text: string): string[] {
  return fold(text).split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '');
}

/**
 * Whether any text holds a blocked term as a whole word — or, for a term of several words, as
 * those words one after the other — whatever the case and the diacritics.
 */
export function containsBlockedTerm(texts: ReadonlyArray<string | null | undefined>, terms: readonly string[]): boolean {
  const phrases = terms.map(words).filter((phrase) => phrase.length > 0);
  if (phrases.length === 0) return false;
  for (const text of texts) {
    if (!text) continue;
    const tokens = words(text);
    for (const phrase of phrases) {
      for (let start = 0; start + phrase.length <= tokens.length; start += 1) {
        if (phrase.every((word, offset) => tokens[start + offset] === word)) return true;
      }
    }
  }
  return false;
}

const URL_PATTERN = /https?:\/\/|www\./i;

/** Whether a text holds a link: `http://`, `https://` or `www.`. */
export function containsUrl(text: string | null | undefined): boolean {
  return typeof text === 'string' && URL_PATTERN.test(text);
}

/** The texts of a review an operator has to see before it is published automatically. */
export interface ReviewTexts {
  readonly title: string | null;
  readonly body: string | null;
  readonly displayName: string | null;
}

/** Whether a review's title, body or display name holds a link or a blocked term (FR-017). */
export function isHeldForModeration(texts: ReviewTexts, blockedTerms: readonly string[]): boolean {
  const all = [texts.title, texts.body, texts.displayName];
  return all.some(containsUrl) || containsBlockedTerm(all, blockedTerms);
}

/** What decides the status a review is written in. There is no rating here, on purpose (FR-094). */
export interface InitialStatusInput {
  readonly mode: ProductReviewModerationMode;
  readonly verified: boolean;
  readonly held: boolean;
}

/**
 * The status of a review an author has just written or edited (data-model §1): `pending` under
 * `manual`, when held, or under `auto_approve_verified` without a verified purchase; `approved`
 * otherwise. Never `rejected`.
 */
export function decideInitialStatus(input: InitialStatusInput): 'pending' | 'approved' {
  if (input.held) return 'pending';
  switch (input.mode) {
    case 'auto_approve_all':
      return 'approved';
    case 'auto_approve_verified':
      return input.verified ? 'approved' : 'pending';
    default:
      return 'pending';
  }
}
