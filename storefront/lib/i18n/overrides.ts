import { cache } from 'react';
import { unstable_rethrow } from 'next/navigation';
import {
  StorefrontTranslationOverridesResponseSchema,
  storefrontTranslationCacheTags,
  translationLanguageOf,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import { backendBaseUrl } from '../env.mjs';
import { channelHeaders } from '../channel/channel-header';
import { MESSAGES } from './messages';
import { rememberRequestOverrides, type TranslationOverrides } from './overrides-scope';

/**
 * The operator's storefront wording for a page (spec 206, FR-003, FR-052, FR-054,
 * `research.md` § R8.4). Server-only.
 *
 * One cached read of `GET /api/v1/i18n/storefront-overrides` per language and channel: Next's
 * data cache keeps it `TRANSLATION_OVERRIDES_REVALIDATE_SECONDS` under the two tags
 * `storefrontTranslationCacheTags` (`@endora-commerce/contracts`) spells, which the
 * backend posts through `StorefrontRevalidator` (`app/api/revalidate`) — the language's on an
 * instance change, the channel's on a channel change — so an edit shows on the next render with
 * no rebuild. A replica the revalidation did not reach refreshes within the window.
 *
 * The channel goes in the URL as well as the `X-Sales-Channel` header: the backend reads the
 * channel its middleware resolves from either, and the URL is what makes the cache entry the
 * channel's own (constitution XII).
 *
 * Nothing here reads the request — the caller names the locale and the channel — so this read adds
 * no request-time dependency of its own: the reference pages are already dynamic, reading the
 * request's headers and cookies (root layout, `getServerContext()`), and a theme page that opts into
 * static rendering keeps it. The read itself is served from Next's data cache (300 s, and the tags).
 *
 * Every failure — the endpoint absent on an older backend, the backend down or slower than
 * `TRANSLATION_OVERRIDES_TIMEOUT_MS`, a malformed answer — is "no overrides": the page renders the
 * shipped catalogue, as it did before overrides existed. The read sits on every page's critical
 * path (`getServerContext()`), so a slow backend costs a page at most that long, never a hang.
 */

export const TRANSLATION_OVERRIDES_REVALIDATE_SECONDS = 300;
export const TRANSLATION_OVERRIDES_TIMEOUT_MS = 1500;

/**
 * The overrides of `locale` on `salesChannelCode`, also remembered for the rest of the request so
 * `tForLocale` merges them in server components. Pass the result to
 * `TranslationOverridesProvider` so client components show them too.
 *
 * Positional primitives, because React's `cache` compares its arguments by identity.
 */
export const loadTranslationOverrides = cache(
  async (locale: string, salesChannelCode: string | undefined): Promise<TranslationOverrides> => {
    const language = translationLanguageOf(locale);
    if (language === null) return remember({ locale, entries: {}, fallback: {} });

    // A locale the catalogue does not ship falls back to English key by key, so the English
    // overrides apply beneath it (FR-004). A shipped locale answers every key itself.
    const needsEnglish = MESSAGES[locale] === undefined && language !== 'en';
    const [entries, english] = await Promise.all([
      readEntries(language, salesChannelCode),
      needsEnglish ? readEntries('en', salesChannelCode) : Promise.resolve<Record<string, string>>({}),
    ]);
    const fallback: Record<string, string> = {};
    for (const [key, text] of Object.entries(english)) {
      if (!Object.prototype.hasOwnProperty.call(entries, key)) fallback[key] = text;
    }
    return remember({ locale, entries, fallback });
  },
);

function remember(overrides: TranslationOverrides): TranslationOverrides {
  rememberRequestOverrides(overrides);
  return overrides;
}

async function readEntries(
  language: TranslationLanguage,
  salesChannelCode: string | undefined,
): Promise<Record<string, string>> {
  const query = new URLSearchParams({ language });
  if (salesChannelCode) query.set('salesChannel', salesChannelCode);
  try {
    const response = await fetch(`${backendBaseUrl()}/api/v1/i18n/storefront-overrides?${query.toString()}`, {
      method: 'GET',
      signal: AbortSignal.timeout(TRANSLATION_OVERRIDES_TIMEOUT_MS),
      headers: { Accept: 'application/json', ...channelHeaders(salesChannelCode) },
      next: {
        revalidate: TRANSLATION_OVERRIDES_REVALIDATE_SECONDS,
        tags: storefrontTranslationCacheTags(language, salesChannelCode),
      },
    });
    // 404: a backend without the storefront surface. Not worth a line per render.
    if (response.status === 404) return {};
    if (!response.ok) {
      console.warn(`[storefront] translation overrides: HTTP ${response.status} for ${language}`);
      return {};
    }
    const parsed = StorefrontTranslationOverridesResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.warn(`[storefront] translation overrides: unexpected answer for ${language}`);
      return {};
    }
    return parsed.data.data.entries;
  } catch (err) {
    // Next's own control-flow errors are not failures of the read.
    unstable_rethrow(err);
    console.warn('[storefront] translation overrides: read failed', err);
    return {};
  }
}
