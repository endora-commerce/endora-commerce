import { CATALOGUE_LOCALES } from './messages';
import { resolveLocaleWithoutConfig } from './locale';
import { LANGUAGE_REQUEST_HEADER } from './locale-path';
import { FALLBACK_LOCALE } from './document-locale';
import { getServerContext } from '../server-context';

/**
 * The language of a page the middleware rewrites to (`/gone`, `/q`): the one the root layout stamps
 * on `<html lang>`, which is the path's, else the channel's default (feature 167). A visitor's
 * `Accept-Language` decides nothing for a rendered page, and a crawler sends none, so an address
 * without a language prefix is told in the shop's own language rather than the platform's fallback
 * under a Polish `<html lang>`. Only when that context cannot be read does the path's language,
 * then the browser's, decide.
 */
export async function rewrittenPageLocale(requestHeaders: Pick<Headers, 'get'>): Promise<string> {
  try {
    return (await getServerContext()).locale;
  } catch {
    const pathLanguage = requestHeaders.get(LANGUAGE_REQUEST_HEADER);
    const acceptLanguage = requestHeaders.get('accept-language');
    return resolveLocaleWithoutConfig({
      acceptLanguage: [pathLanguage, acceptLanguage].filter((v): v is string => Boolean(v)).join(',') || null,
      available: CATALOGUE_LOCALES,
      fallback: FALLBACK_LOCALE,
    });
  }
}
