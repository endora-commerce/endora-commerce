import { LANGUAGE_FALLBACK, type ErrorCode, type TranslationLanguage, type UrlRedirectIssue } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/** The HTTP status each refusal answers with (`specs/213-url-redirects/contracts/admin-api.md` §5). */
const REFUSAL_STATUS: Readonly<Record<string, number>> = {
  URL_REDIRECT_RULE_NOT_FOUND: 404,
  URL_REDIRECT_SOURCE_INVALID: 422,
  URL_REDIRECT_SOURCE_PROTECTED: 422,
  URL_REDIRECT_SOURCE_TAKEN: 409,
  URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED: 422,
  URL_REDIRECT_PATTERN_INVALID: 422,
  URL_REDIRECT_TARGET_INVALID: 422,
  URL_REDIRECT_TARGET_OFFSITE: 422,
  URL_REDIRECT_TARGET_ENTITY_NOT_FOUND: 422,
  URL_REDIRECT_LOOP: 409,
  URL_REDIRECT_CHAIN: 409,
  URL_REDIRECT_SHADOWS_LIVE_PAGE: 409,
  URL_REDIRECT_LIMIT_REACHED: 422,
  URL_REDIRECT_LANGUAGE_NOT_SERVED: 422,
  URL_REDIRECT_VERSION_CONFLICT: 409,
  URL_REDIRECT_SOURCE_CASE_VARIANT: 422,
  URL_REDIRECT_CASE_VARIANTS_EXIST: 422,
  URL_REDIRECT_IMPORT_NOT_REVERTIBLE: 409,
  URL_REDIRECT_BULK_CHANGE_IN_PROGRESS: 409,
  URL_REDIRECT_TEST_HOST_NOT_ALLOWED: 422,
  URL_REDIRECT_TEST_LIMIT_REACHED: 429,
  URL_REDIRECT_OPERATION_NOT_FOUND: 404,
  URL_REDIRECT_OPERATION_ALREADY_UNDONE: 409,
  UNKNOWN_SALES_CHANNEL: 422,
};

/**
 * The English sentence of each refusal: what the error envelope carries before it translates, and
 * what an import report row falls back to when the bundle has no sentence for its code.
 */
const REFUSAL_MESSAGE: Readonly<Record<string, string>> = {
  URL_REDIRECT_RULE_NOT_FOUND: 'This redirect does not exist.',
  URL_REDIRECT_SOURCE_INVALID: 'The old address is not a valid storefront path.',
  URL_REDIRECT_SOURCE_PROTECTED:
    'The storefront itself needs this address, as it does the cart, the checkout and the sign-in, so it cannot be redirected. Choose another old address.',
  URL_REDIRECT_SOURCE_TAKEN: 'Another redirect already uses this old address.',
  URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED:
    'Regular expressions are not supported. Use * for one segment and ** for the rest of the address, and percent-encode literal characters.',
  URL_REDIRECT_PATTERN_INVALID: 'The pattern places its wildcards where they are not allowed.',
  URL_REDIRECT_TARGET_INVALID: 'The new address is not valid.',
  URL_REDIRECT_TARGET_OFFSITE: 'The new address leaves the storefront for a host that is not allowed.',
  URL_REDIRECT_TARGET_ENTITY_NOT_FOUND: 'The page this redirect points to does not exist.',
  URL_REDIRECT_LOOP: 'This redirect would create a loop.',
  URL_REDIRECT_CHAIN: 'This redirect would create a chain of redirects.',
  URL_REDIRECT_SHADOWS_LIVE_PAGE: 'The old address is a live page; confirm that the redirect should hide it.',
  URL_REDIRECT_LIMIT_REACHED: 'The sales channel has reached its redirect limit.',
  URL_REDIRECT_LANGUAGE_NOT_SERVED: 'The sales channel does not offer this language.',
  URL_REDIRECT_VERSION_CONFLICT: 'This redirect was changed by someone else. Reload and try again.',
  URL_REDIRECT_SOURCE_CASE_VARIANT: 'Another redirect uses this old address with different capital letters, and this sales channel ignores case.',
  URL_REDIRECT_CASE_VARIANTS_EXIST: 'Case sensitivity cannot be turned off while redirects on this sales channel differ only in capital letters.',
  URL_REDIRECT_IMPORT_NOT_REVERTIBLE: 'This import was already undone, or it is too old to undo.',
  URL_REDIRECT_BULK_CHANGE_IN_PROGRESS: 'Redirects are being changed in bulk, for example by an import. Try again in a moment.',
  URL_REDIRECT_TEST_HOST_NOT_ALLOWED:
    "The address to test against is neither this sales channel's storefront nor a host allowed for the tester.",
  URL_REDIRECT_TEST_LIMIT_REACHED: 'A test run is already in progress, or the list has more than 10 000 addresses. Try again when it finishes.',
  URL_REDIRECT_OPERATION_NOT_FOUND: 'This bulk deletion does not exist or can no longer be undone.',
  URL_REDIRECT_OPERATION_ALREADY_UNDONE: 'This bulk deletion has already been undone.',
  UNKNOWN_SALES_CHANNEL: 'The sales channel does not exist.',
  // Import report codes (`contracts/csv-format.md`): never thrown, only reported per row.
  DUPLICATE_IN_FILE: 'Another row of the file has the same old address; only the first one is used.',
  TARGET_TYPE_REQUIRED:
    'The new address is neither a path beginning with / nor a full address beginning with http:// or https://. Name its kind in the target_type column.',
  VALIDATION_FAILED: 'The request is not valid.',
};

/** The HTTP status of a refusal code. */
export function refusalStatus(code: string): number {
  return REFUSAL_STATUS[code] ?? 422;
}

/** The refusal as the error envelope carries it. */
export function refusalError(issue: UrlRedirectIssue): HttpError {
  return new HttpError(refusalStatus(issue.code), issue.code as ErrorCode, refusalMessage(issue), issue.details ?? {});
}

/**
 * A sentence of this module's own bundle in `language`, `{name}`s filled from `params`, or `null`
 * when the bundle has none. Injected by the composition (`_i18n`'s `adminI18nService`), so the
 * services stay testable with a stub.
 */
export type RuleMessageTranslate = (
  key: string,
  language: TranslationLanguage,
  params?: Readonly<Record<string, string | number>>,
) => Promise<string | null>;

/** The refusals an import report has of its own, read from `import.refusal.<CODE>`. */
const FILE_REFUSALS: ReadonlySet<string> = new Set(['DUPLICATE_IN_FILE', 'TARGET_TYPE_REQUIRED', 'UNKNOWN_SALES_CHANNEL']);

/** Why an old address and the query handling do not fit: a file sets that in its `query` column (#3362). */
const QUERY_REASONS: ReadonlySet<unknown> = new Set(['query_without_match', 'match_without_query']);

/** A warning with no sentence in the bundle. */
const WARNING_FALLBACK = 'The row was imported with a warning.';

/**
 * The bundle keys a refusal's sentence is read from, the most specific first: the file's own
 * refusals from `import.refusal.<CODE>`; an address whose query does not fit from
 * `import.refusal.<CODE>.<reason>`, which names the file's column; the others from `errors.<CODE>.<token>` when the details
 * name a token (`details.code`), then `errors.<CODE>` — the keys the admin's own refusal labels use.
 */
function refusalKeys(issue: UrlRedirectIssue): string[] {
  if (FILE_REFUSALS.has(issue.code)) return [`import.refusal.${issue.code}`];
  const base = `errors.${issue.code}`;
  const reason = issue.details?.['reason'];
  if (issue.code === 'URL_REDIRECT_SOURCE_INVALID' && QUERY_REASONS.has(reason)) {
    return [`import.refusal.${issue.code}.${String(reason)}`, base];
  }
  const token = issue.details?.['code'];
  return typeof token === 'string' && /^[a-z_]+$/.test(token) ? [`${base}.${token}`, base] : [base];
}

/** The details a sentence's `{name}`s may name: the plain strings and numbers. */
function sentenceParams(details: UrlRedirectIssue['details']): Record<string, string | number> {
  const params: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(details ?? {})) {
    if (typeof value === 'string' || typeof value === 'number') params[name] = value;
  }
  return params;
}

/**
 * A refusal's sentence in `language`, from this module's bundle (`specs/conventions/module-i18n.md`,
 * case 1): an import report row carries it beside its code (T081a). With no translator, or no
 * sentence in the bundle, the English of {@link REFUSAL_MESSAGE}.
 */
export async function refusalSentence(
  issue: UrlRedirectIssue,
  language: TranslationLanguage = LANGUAGE_FALLBACK,
  translate?: RuleMessageTranslate,
): Promise<string> {
  if (translate !== undefined) {
    const params = sentenceParams(issue.details);
    for (const key of refusalKeys(issue)) {
      const sentence = await translate(key, language, params);
      if (sentence !== null) return sentence;
    }
  }
  return refusalMessage(issue);
}

/**
 * A warning's sentence in `language`, from `warnings.<CODE>` of this module's bundle (T081a); its
 * `details` fill the sentence's `{name}`s (T153).
 */
export async function warningSentence(
  code: string,
  language: TranslationLanguage = LANGUAGE_FALLBACK,
  translate?: RuleMessageTranslate,
  details?: UrlRedirectIssue['details'],
): Promise<string> {
  const sentence =
    translate === undefined
      ? null
      : details === undefined
        ? await translate(`warnings.${code}`, language)
        : await translate(`warnings.${code}`, language, sentenceParams(details));
  return sentence ?? WARNING_FALLBACK;
}

/** The English sentence; a loop names the sources of its rules (review N1), a keep-the-rest chain its ways out (N2). */
function refusalMessage(issue: UrlRedirectIssue): string {
  const sourceList = issue.details?.['sourceList'];
  if (issue.code === 'URL_REDIRECT_LOOP' && typeof sourceList === 'string' && sourceList !== '') {
    if (issue.details?.['preexisting'] === true) {
      return `The redirects from ${sourceList} already send visitors in a loop, and this change would lead more visitors into it. Fix that loop first: change or delete one of its redirects.`;
    }
    return `This change would send visitors in a loop through the redirects from ${sourceList}. Change or delete them together, or point one of them elsewhere.`;
  }
  if (issue.code === 'URL_REDIRECT_CHAIN' && issue.details?.['unflattenable'] === 'keep_remainder') {
    return KEEP_REMAINDER_CHAIN_MESSAGE;
  }
  return REFUSAL_MESSAGE[issue.code] ?? 'The redirect was refused.';
}

const KEEP_REMAINDER_CHAIN_MESSAGE =
  'The old address itself would take two redirects, and flattening cannot fix it without breaking the longer addresses this rule keeps. ' +
  'Add an exact redirect from the old address to the final page, make the next redirect keep the rest of the address too, or point this rule elsewhere.';

/**
 * A loop refusal's `details.sources` and `details.sourceList`: each rule's source as the operator
 * wrote it with its language, in cycle order, and the same joined for the sentence's `{sourceList}`
 * — a language rule's source followed by its language, as `/sommer (de)` (review of #2726, nit).
 */
export function loopSourceDetails(sources: readonly { readonly source: string; readonly languageCode: string | null }[]): {
  sources: { source: string; languageCode: string | null }[];
  sourceList: string;
} {
  return {
    sources: sources.map(({ source, languageCode }) => ({ source, languageCode })),
    sourceList: sources.map(({ source, languageCode }) => (languageCode === null ? source : `${source} (${languageCode})`)).join(', '),
  };
}

/**
 * The `URL_REDIRECT_LOOP` refusal for a cycle: its rules by id (`null` for the rule being saved)
 * and by source. A loop that was in force before the change (review of #2726 delta, D3) is still
 * refused, as research R-12 amendment N1 rules, but carries `details.preexisting: true` and the
 * token `details.code: 'preexisting'`, which picks the sentence `errors.URL_REDIRECT_LOOP.preexisting`.
 */
export function loopRefusal(
  ruleIds: readonly (string | null)[],
  sources: readonly { readonly source: string; readonly languageCode: string | null }[],
  preexisting: boolean,
): UrlRedirectIssue {
  return {
    code: 'URL_REDIRECT_LOOP',
    details: { ruleIds: [...ruleIds], ...loopSourceDetails(sources), ...(preexisting ? { preexisting: true, code: 'preexisting' } : {}) },
  };
}

/**
 * The details of `KEEP_REMAINDER_CHAIN_LEFT` (T140): the rule left and the one its target reaches,
 * and the rule's old address as the operator wrote it, for the sentence's `{source}` — a language
 * rule's followed by its language, as a loop refusal writes it.
 */
export function chainLeftDetails(
  chain: readonly (string | null)[],
  left: { readonly source: string; readonly languageCode: string | null },
): Record<string, unknown> {
  return { ruleId: chain[0] ?? null, chain: [...chain], source: loopSourceDetails([left]).sourceList };
}

/** Throws the first refusal, when there is one. */
export function throwFirstRefusal(refusals: readonly UrlRedirectIssue[]): void {
  const first = refusals[0];
  if (first !== undefined) throw refusalError(first);
}
