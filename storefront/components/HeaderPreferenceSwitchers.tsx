'use client';

import { Suspense, useEffect, useState, useTransition, type ChangeEvent, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { CurrencyPicker } from '../lib/dictionary/pickers/CurrencyPicker';
import { useDictionary } from '../lib/dictionary/DictionaryProvider';
import { useUrlLanguageState } from '../lib/i18n/localized-link';
import { localizePath, stripLocalePrefix } from '../lib/i18n/locale-path';
import { PAGE_LANGUAGE_PATHS_ATTRIBUTE } from '../lib/i18n/page-language-paths-attribute';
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
 * hreflang>` or its marker. A language the page is known not to have leads to that
 * language's home page (issue #3040). Only a page that names no address at all gets its
 * own path with the prefix swapped.
 * The query (filters, a page number, a variant) is kept on every option, except the page number
 * of a blog list, whose pages differ per language. Following an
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
 * absolute on the page's origin (`metadataBase`: the channel's storefront origin, else
 * the build-time site URL); the switcher keeps the visitor on the origin they are on,
 * which may be another host serving the channel.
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

/** The paths the page itself names (`PageLanguagePathsMarker`). */
function documentPaths(): PageLanguagePaths {
  const marker = document.querySelector(`[${PAGE_LANGUAGE_PATHS_ATTRIBUTE}]`);
  try {
    return (JSON.parse(marker?.getAttribute(PAGE_LANGUAGE_PATHS_ATTRIBUTE) ?? '{}') as PageLanguagePaths | null) ?? NO_PATHS;
  } catch {
    return NO_PATHS;
  }
}

/** `path` with the page's query, unless it carries one of its own. */
function withSearch(path: string, search: string): string {
  return path.includes('?') ? path : `${path}${search}`;
}

/** `search` without the page number. */
function withoutPageNumber(search: string): string {
  const params = new URLSearchParams(search);
  if (!params.has('page')) return search;
  params.delete('page');
  const rest = params.toString();
  return rest ? `?${rest}` : '';
}

/** On the pager of a list whose pages differ per language (the blog's). */
export const OWN_PAGES_ATTRIBUTE = 'data-own-pages-per-language';

interface LocaleLinksProps {
  label: string;
  homeLabel: string;
  search: string;
  paths: PageLanguagePaths;
  /** Whether page 5 of this list is another page, or none, in another language (issue #3042). */
  ownPages: boolean;
}

function LocaleLinks({ label, homeLabel, search: pageSearch, paths, ownPages }: LocaleLinksProps): ReactNode {
  const state = useUrlLanguageState();
  const pathname = usePathname() ?? '/';
  const dictionary = useDictionary();
  const [alternates, setAlternates] = useState<Record<string, string>>({});
  const [pagePaths, setPagePaths] = useState(NO_PATHS);
  const [pagerOwnPages, setPagerOwnPages] = useState(false);
  useEffect(() => {
    setAlternates(documentAlternates());
    setPagePaths(documentPaths());
    setPagerOwnPages(document.querySelector(`[${OWN_PAGES_ATTRIBUTE}]`) !== null);
  }, [pathname, pageSearch]);
  // The server's paths belong to the page they were rendered with. The header stays as it is when
  // the visitor moves on, so on any other page they no longer apply.
  const [rendered, setRendered] = useState({ paths, pathname });
  if (rendered.paths !== paths) setRendered({ paths, pathname });
  const serverPaths = rendered.pathname === pathname ? paths : NO_PATHS;
  const knownPaths = Object.keys(serverPaths).length > 0 ? serverPaths : pagePaths;
  const languagesKnown = Object.keys(knownPaths).length > 0;
  // The blog's list in another language starts at its first page.
  const search = pagerOwnPages || (ownPages && rendered.pathname === pathname) ? withoutPageNumber(pageSearch) : pageSearch;

  if (state.languages.length < 2) return null;
  const logicalPath = stripLocalePrefix(pathname, state);
  const nativeLabel = (code: string): string =>
    dictionary.languages.find((l) => l.code.toLowerCase() === code.toLowerCase())?.nativeLabel || code;

  return (
    <nav aria-label={label} className="industria-topbar__switcher">
      <ul>
        {state.languages.map((language) => {
          const code = language.languageCode;
          const served = knownPaths[code];
          const own = alternates[code.toLowerCase()] ?? (served ? alternatePath(served) : null);
          // The page does not exist in this language, so its address there would answer "not found".
          const toHome = !own && languagesKnown && code !== state.current;
          const swapped = localizePath(toHome ? '/' : `${logicalPath}${search}`, state, code);
          const href = own ? withSearch(own, search) : swapped;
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
                {toHome ? <span className="sr-only" lang={state.current}>{`, ${homeLabel}`}</span> : null}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function LocaleLinksWithSearch({ paths, ownPages, ...labels }: Omit<LocaleLinksProps, 'search'>): ReactNode {
  const params = useSearchParams();
  const query = params?.toString() ?? '';
  return <LocaleLinks {...labels} search={query ? `?${query}` : ''} paths={paths} ownPages={ownPages} />;
}

/** The language switcher: one link per channel language; hidden for a single-language channel. */
export function LocaleSwitcher({
  paths = NO_PATHS,
  ownPages = false,
  ...labels
}: {
  label: string;
  /** Said after a language whose link leads to the home page, for screen readers. */
  homeLabel: string;
  /** The page's own path per language, from the server (`pageLanguagePaths`); empty when it has none. */
  paths?: PageLanguagePaths;
  /** From the server too (`pageHasOwnPages`): the list's page number means nothing in another language. */
  ownPages?: boolean;
}): ReactNode {
  return (
    <Suspense fallback={<LocaleLinks {...labels} search="" paths={paths} ownPages={ownPages} />}>
      <LocaleLinksWithSearch {...labels} paths={paths} ownPages={ownPages} />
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
