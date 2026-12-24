'use client';

import { Suspense, useEffect, useState, useTransition, type ChangeEvent, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { CurrencyPicker } from '../lib/dictionary/pickers/CurrencyPicker';
import { useDictionary } from '../lib/dictionary/DictionaryProvider';
import { useUrlLanguageState } from '../lib/i18n/localized-link';
import { localizePath, stripLocalePrefix } from '../lib/i18n/locale-path';
import type { PageLanguagePaths } from '../lib/i18n/page-languages';

/**
 * Header language + currency switchers.
 *
 * The currency is a preference: a site-wide cookie and a refresh of the server
 * tree, so `getServerContext` picks it up on the next render.
 *
 * The language is not (feature 167, `specs/167-storefront-locale-path/`): it is the
 * first segment of the URL, which beats any cookie (OR-4). So the language switcher
 * is a list of real links, one per channel language, to the current page in that
 * language (OR-6) — it works without JavaScript. A product's English key differs from
 * its Polish one, so each option leads to the page's own address in that language: the
 * server renders it from `paths` (issue #2880), and after a client-side navigation, which
 * does not render the header again, it comes from the page's `<link rel="alternate"
 * hreflang>`. A page that names addresses, but none in a language, links that option to the
 * language's home page (a prefix swap would 404). Only a page that names none gets its own path
 * with the prefix swapped.
 * The query (filters, a page number, a variant) is kept on every option. Following an
 * option also writes the `lang` cookie (OR-11), which chooses where the next
 * unprefixed visit is sent; the click handler never cancels the navigation.
 */

const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365; // 1 year

function preferenceCookie(name: string, value: string): string {
  return `${name}=${encodeURIComponent(value)}; path=/; max-age=${COOKIE_MAX_AGE_SECONDS}; samesite=lax`;
}

/** The cookie the language switcher writes (OR-11). */
export function languageCookie(languageCode: string): string {
  return preferenceCookie('lang', languageCode);
}

function setPreferenceCookie(name: string, value: string): void {
  document.cookie = preferenceCookie(name, value);
}

/**
 * The path, query and fragment of an alternate's `href`. The head's alternates are
 * absolute on the configured site URL (`metadataBase`); the switcher keeps the visitor
 * on the origin they are on, which may be another host serving the channel.
 */
export function alternatePath(href: string): string | null {
  try {
    const url = new URL(href, 'http://origin.invalid');
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

/** The `hreflang` alternates the page published in its head, by language code. */
function documentAlternates(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="alternate"][hreflang]')) {
    const code = link.getAttribute('hreflang');
    const href = link.getAttribute('href');
    const path = href ? alternatePath(href) : null;
    if (code && path && code !== 'x-default') out[code.toLowerCase()] = path;
  }
  return out;
}

const NO_PATHS: PageLanguagePaths = {};

/** `path` with the page's query, unless it carries one of its own. */
function withSearch(path: string, search: string): string {
  return path.includes('?') ? path : `${path}${search}`;
}

function LocaleLinks({ label, search, paths }: { label: string; search: string; paths: PageLanguagePaths }): ReactNode {
  const state = useUrlLanguageState();
  const pathname = usePathname() ?? '/';
  const dictionary = useDictionary();
  const [alternates, setAlternates] = useState<Record<string, string>>({});
  useEffect(() => {
    setAlternates(documentAlternates());
  }, [pathname, search]);
  // The server's paths belong to the page they were rendered with. The header stays as it is when
  // the visitor moves on, so on any other page they no longer apply.
  const [rendered, setRendered] = useState({ paths, pathname });
  if (rendered.paths !== paths) setRendered({ paths, pathname });
  const serverPaths = rendered.pathname === pathname ? paths : NO_PATHS;

  if (state.languages.length < 2) return null;
  const logicalPath = stripLocalePrefix(pathname, state);
  const nativeLabel = (code: string): string =>
    dictionary.languages.find((l) => l.code.toLowerCase() === code.toLowerCase())?.nativeLabel || code;

  return (
    <nav aria-label={label} className="industria-topbar__switcher">
      <ul>
        {state.languages.map((language) => {
          const code = language.languageCode;
          const served = serverPaths[code];
          const own = alternates[code.toLowerCase()] ?? (served ? alternatePath(served) : null);
          // The page names its addresses but none in this language: a prefix swap would 404, so
          // the option leads to that language's home page instead.
          const pageNamesAddresses = Object.keys(alternates).length > 0 || Object.keys(serverPaths).length > 0;
          const href = own
            ? withSearch(own, search)
            : pageNamesAddresses
              ? localizePath('/', state, code)
              : localizePath(`${logicalPath}${search}`, state, code);
          return (
            <li key={code}>
              <a
                href={href}
                hrefLang={code}
                lang={code}
                aria-current={code === state.current ? 'page' : undefined}
                onClick={() => setPreferenceCookie('lang', code)}
              >
                {nativeLabel(code)}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function LocaleLinksWithSearch({ label, paths }: { label: string; paths: PageLanguagePaths }): ReactNode {
  const params = useSearchParams();
  const query = params?.toString() ?? '';
  return <LocaleLinks label={label} search={query ? `?${query}` : ''} paths={paths} />;
}

/** The language switcher: one link per channel language; hidden for a single-language channel. */
export function LocaleSwitcher({
  label,
  paths = NO_PATHS,
}: {
  label: string;
  /** The page's own path per language, from the server (`pageLanguagePaths`); empty when it has none. */
  paths?: PageLanguagePaths;
}): ReactNode {
  return (
    <Suspense fallback={<LocaleLinks label={label} search="" paths={paths} />}>
      <LocaleLinksWithSearch label={label} paths={paths} />
    </Suspense>
  );
}

export function CurrencySwitcher({
  currency,
  label,
  id = 'b2b-currency',
}: {
  currency?: string | undefined;
  /** The switcher's caption, in the page's language ("Currency:"). */
  label: string;
  /**
   * Control id. The desktop topbar keeps the default; the mobile drawer (issue
   * #2144) passes its own so both can sit in the DOM without colliding.
   */
  id?: string;
}): ReactNode {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const onChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    setPreferenceCookie('currency', event.target.value);
    startTransition(() => router.refresh());
  };
  return (
    <div className="industria-topbar__switcher">
      <label htmlFor={id}>{label}</label>
      {currency ? (
        <CurrencyPicker id={id} name="currency" value={currency} onChange={onChange} />
      ) : (
        <CurrencyPicker id={id} name="currency" onChange={onChange} />
      )}
    </div>
  );
}
