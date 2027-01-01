/**
 * The filter landing page signature — `specs/218-filter-landing-pages/contracts/storefront-api.md`
 * §1 and §3, research R-2 and R-3 (ruling OQ-4).
 *
 * **Pure and importable by the storefront bundle.** This file imports nothing — no `zod`, no other
 * contracts file — so the category route can compute a request's signature without pulling the
 * schemas in; the package entry re-exports it from `filter-landing-pages.ts`, and
 * `@endora-commerce/contracts/filter-landing-page-signature` is its Zod-free subpath (the
 * `url-redirect-matcher` precedent of spec 213).
 *
 * One canonical string per filter set, shared by the backend writer, the storefront's category
 * route and the import file, so the three cannot disagree about which landing page a state is:
 *
 * ```
 * signature = join(';', for key in sort(keys): key + '=' + join('|', sort(unique(values[key]))))
 * ```
 *
 * with `%`, `;`, `|` and `=` percent-encoded inside keys and values and sorting by code point.
 * Values are compared exactly, as the catalogue listing compares them: **no** case folding and no
 * Unicode normalisation — `BOSCH` and `bosch` are two values (research R-3).
 */

/** One filter of a landing page: an attribute key and the option codes selected for it. */
export interface LandingFilter {
  readonly attributeKey: string;
  readonly values: readonly string[];
}

/** The canonical form of a filter set: what {@link canonicalLandingFilters} answers. */
export interface CanonicalLandingFilter {
  readonly attributeKey: string;
  readonly values: string[];
}

/** At most this many filter values make a landing page (FR-002). */
export const LANDING_FILTER_VALUES_MAX = 8;
/** At most this many attributes make a landing page (FR-002). */
export const LANDING_FILTER_ATTRIBUTES_MAX = 4;

/** A slug holds at most this many characters (FR-004). */
export const LANDING_SLUG_MAX_LENGTH = 160;

/** Spec 214's key grammar: lower-case words of ASCII letters and digits joined by single hyphens. */
const LANDING_SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * A slug as it is stored and compared: NFC, lower case (FR-004). Applied to what an operator
 * types and to the storefront's path segment alike; the grammar is checked on the result.
 */
export function normalizeLandingSlug(slug: string): string {
  return slug.normalize('NFC').toLowerCase();
}

/** Whether a normalised slug is in the grammar and at most {@link LANDING_SLUG_MAX_LENGTH} long. */
export function isLandingSlug(slug: string): boolean {
  return slug.length <= LANDING_SLUG_MAX_LENGTH && LANDING_SLUG_PATTERN.test(slug);
}

/** A signature text that is not in the grammar — the import file's `filters` cell, typically. */
export class LandingFilterSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LandingFilterSyntaxError';
  }
}

/** Compares two strings by Unicode code point, not by UTF-16 code unit. */
function compareCodePoints(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const difference = left[i]!.codePointAt(0)! - right[i]!.codePointAt(0)!;
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

/** Canonical form: keys and values sorted by code point, values de-duplicated, empty values dropped. */
export function canonicalLandingFilters(filters: readonly LandingFilter[]): CanonicalLandingFilter[] {
  const byKey = new Map<string, Set<string>>();
  for (const filter of filters) {
    const values = byKey.get(filter.attributeKey) ?? new Set<string>();
    for (const value of filter.values) if (value !== '') values.add(value);
    byKey.set(filter.attributeKey, values);
  }
  return [...byKey.entries()]
    .filter(([attributeKey, values]) => attributeKey !== '' && values.size > 0)
    .sort(([a], [b]) => compareCodePoints(a, b))
    .map(([attributeKey, values]) => ({ attributeKey, values: [...values].sort(compareCodePoints) }));
}

const ESCAPES: Readonly<Record<string, string>> = { '%': '%25', ';': '%3B', '|': '%7C', '=': '%3D' };
const UNESCAPES: Readonly<Record<string, string>> = { '%25': '%', '%3B': ';', '%7C': '|', '%3D': '=' };

function escapePart(text: string): string {
  return text.replace(/[%;|=]/g, (character) => ESCAPES[character]!);
}

function unescapePart(text: string, whole: string): string {
  return text.replace(/%(.{0,2})/g, (escape: string) => {
    const character = UNESCAPES[escape.toUpperCase()];
    if (character === undefined) throw new LandingFilterSyntaxError(`"${whole}" holds "${escape}", which is not %25, %3B, %7C or %3D.`);
    return character;
  });
}

/** `key=v1|v2;key2=v3`, with `%`, `;`, `|`, `=` percent-encoded inside keys and values. */
export function landingFilterSignature(filters: readonly LandingFilter[]): string {
  return canonicalLandingFilters(filters)
    .map((filter) => `${escapePart(filter.attributeKey)}=${filter.values.map(escapePart).join('|')}`)
    .join(';');
}

/**
 * The inverse of {@link landingFilterSignature}, answering the canonical filter set; throws
 * {@link LandingFilterSyntaxError} on malformed input. Keys and values may come in any order and a
 * key may repeat — the answer is canonical — but nothing may be empty and every `%` must be one of
 * the four escapes.
 */
export function parseLandingFilters(text: string): CanonicalLandingFilter[] {
  if (text === '') throw new LandingFilterSyntaxError('The filter text is empty.');
  const filters: LandingFilter[] = [];
  for (const segment of text.split(';')) {
    const parts = segment.split('=');
    if (parts.length !== 2) throw new LandingFilterSyntaxError(`"${segment}" is not one "key=values" pair.`);
    const [rawKey, rawValues] = parts as [string, string];
    if (rawKey === '') throw new LandingFilterSyntaxError(`"${segment}" has no attribute key.`);
    const values = rawValues.split('|');
    if (values.some((value) => value === '')) throw new LandingFilterSyntaxError(`"${segment}" has an empty value.`);
    filters.push({ attributeKey: unescapePart(rawKey, text), values: values.map((value) => unescapePart(value, text)) });
  }
  return canonicalLandingFilters(filters);
}

/**
 * The signature of a category request's filter state, or `null` when the state cannot equal a
 * landing page: a price bound present, no attribute filter, or more than 8 values.
 * Input: the request's `filter[attr.<key>]` values as the page already collects them — decoded
 * once from the query, never folded.
 */
export function requestLandingSignature(input: {
  readonly attributeFilters: Readonly<Record<string, readonly string[]>>;
  readonly hasPriceBound: boolean;
}): string | null {
  if (input.hasPriceBound) return null;
  const filters = canonicalLandingFilters(
    Object.entries(input.attributeFilters).map(([attributeKey, values]) => ({ attributeKey, values })),
  );
  if (filters.length === 0) return null;
  if (filters.reduce((count, filter) => count + filter.values.length, 0) > LANDING_FILTER_VALUES_MAX) return null;
  return landingFilterSignature(filters);
}

/** One half of a landing address's answer: spec 214's category step, or the landing resolve. */
export type LandingRedirectPart = { readonly redirect: false } | { readonly redirect: true; readonly permanent: boolean };

/**
 * Spec 214's `categoryForKey` answer composed with the landing resolve's (research R-2 step 4):
 * one response — `'render'`, or one redirect to the landing page's canonical path, temporary
 * (`307`) when either part is temporary, else permanent (`308`). A temporary answer is never made
 * permanent by composition.
 */
export function composeLandingRedirect(category: LandingRedirectPart, resolve: LandingRedirectPart): 'render' | 307 | 308 {
  if (!category.redirect && !resolve.redirect) return 'render';
  const temporary = (category.redirect && !category.permanent) || (resolve.redirect && !resolve.permanent);
  return temporary ? 307 : 308;
}
