import { cache } from 'react';

/**
 * The operator's storefront wording for one page language (spec 206, FR-003, FR-054): what
 * `loadTranslationOverrides()` (`./overrides`) answers and `TranslationOverridesProvider`
 * (`./translation-overrides`) hands to client components.
 *
 * Only the overridden entries travel — never a second copy of the catalogue.
 *
 *  - `entries` — the effective overrides of the page's language and channel (layers 3–5: the
 *    channel's, the instance's, the overlay's), plural groups expanded to suffixed keys.
 *  - `fallback` — for a locale the catalogue does not ship, the English overrides of the keys
 *    `entries` does not answer, because those keys fall back to English (FR-004). Empty for a
 *    shipped locale, whose catalogue answers every key itself.
 */
export interface TranslationOverrides {
  readonly locale: string;
  readonly entries: Readonly<Record<string, string>>;
  readonly fallback: Readonly<Record<string, string>>;
}

/**
 * The overrides loaded in the request being rendered, by locale.
 *
 * React's `cache` is per request inside a Server Components render, so this is the request's
 * own map, and one request's — one channel's — wording never reaches another's. Everywhere else
 * `cache` memoises nothing: the SSR pass of a client component, the browser and a build step get
 * a fresh, empty map on every call, which is why client components read the provider instead
 * (`useTranslator`), never this.
 */
const requestScope = cache((): Map<string, TranslationOverrides> => new Map());

/** Record what `loadTranslationOverrides()` answered, so `tForLocale` merges it for the rest of the request. */
export function rememberRequestOverrides(overrides: TranslationOverrides): void {
  requestScope().set(overrides.locale, overrides);
}

/** The overrides this request loaded for `locale`, if any. */
export function requestOverrides(locale: string): TranslationOverrides | undefined {
  return requestScope().get(locale);
}
