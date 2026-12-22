/**
 * The field a refusal is about (`specs/213-url-redirects/` T067, designer review M1), so the form
 * shows it at that field — wired to it as its error — rather than in the list under the form.
 *
 * - `source` — the old address: it is not a path, it is the storefront's own, another rule has it
 *   (in any letter case), or it is a pattern the matcher does not take;
 * - `target` — the path or https:// address the visitor is sent to;
 * - `entity` — the product, category or page picked as the target;
 * - `language` — the rule's language.
 *
 * A loop, a chain, a hidden live page, the limit and a version conflict are about the rule as a
 * whole, and answer `null`: they stay with the form.
 */
export type IssueField = 'source' | 'target' | 'entity' | 'language';

const FIELD_OF_CODE: Readonly<Record<string, IssueField>> = {
  URL_REDIRECT_SOURCE_INVALID: 'source',
  URL_REDIRECT_SOURCE_PROTECTED: 'source',
  URL_REDIRECT_SOURCE_TAKEN: 'source',
  URL_REDIRECT_SOURCE_CASE_VARIANT: 'source',
  URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED: 'source',
  URL_REDIRECT_PATTERN_INVALID: 'source',
  URL_REDIRECT_TARGET_INVALID: 'target',
  URL_REDIRECT_TARGET_OFFSITE: 'target',
  URL_REDIRECT_TARGET_ENTITY_NOT_FOUND: 'entity',
  URL_REDIRECT_LANGUAGE_NOT_SERVED: 'language',
};

export function fieldOfIssue(code: string): IssueField | null {
  return Object.prototype.hasOwnProperty.call(FIELD_OF_CODE, code) ? (FIELD_OF_CODE[code] ?? null) : null;
}
