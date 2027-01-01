import type { ChannelUrlLanguage, ChannelUrlLanguageAlias } from './storefront-language-path.js';

/**
 * How a storefront path names its language (`specs/167-storefront-locale-path/`
 * `contracts/url-shape.md` §3 to §5): the part that depends on the path, its query and the
 * channel's URL languages alone (issue #2707).
 *
 * Two callers read a path through it, so that they cannot disagree: the storefront's
 * `parseLocalePath`, which adds the `lang` cookie, `Accept-Language` and the redirects, and the
 * redirect checks of `url_redirects`, which follow every language a request could be given.
 *
 * Middleware-safe: no value import, so the storefront takes it through the
 * `@endora-commerce/contracts/storefront-locale-path` subpath without the Zod schemas.
 */

/**
 * The top-level segments that are **language-neutral** (`specs/167-storefront-locale-path/`
 * `contracts/url-shape.md` §4, OR-8): never prefixed with a language, never redirected
 * for one, and given no language headers by the middleware. Every entry is a segment
 * the storefront reserves (a unit test there holds it).
 *
 * - `api` — route handlers (cache revalidation and the like), not pages;
 * - `pwa` — the service worker's files;
 * - `offline` — the static offline page, precached at one address;
 * - `service-unavailable` — the outage rewrite target, never linked;
 * - `gone` — the rewrite target of a URL redirect rule answering 410 (spec 213), never linked;
 * - the files served at the root (`robots.txt`, `llms.txt`, `sitemap.xml`, `manifest.webmanifest`);
 * - `seo-sitemaps` — the rewrite target of the sitemap's files (spec 217), never linked;
 * - `q` — a printed QR code of a file (spec 225): one address, whatever the languages of the shop.
 *
 * Route handlers in the page namespace (`/newsletter/subscribe`, `/session-expired`)
 * are deliberately **not** here: they are reached from a page and keep its prefix.
 */
export const STOREFRONT_LANGUAGE_NEUTRAL_SEGMENTS: readonly string[] = [
  'api',
  'gone',
  'pwa',
  'q',
  'offline',
  'service-unavailable',
  'robots.txt',
  'llms.txt',
  'sitemap.xml',
  'seo-sitemaps',
  'manifest.webmanifest',
];

const NEUTRAL: ReadonlySet<string> = new Set(STOREFRONT_LANGUAGE_NEUTRAL_SEGMENTS);

/**
 * The paths that were the storefront middleware's whole population before the default
 * robots policy widened its matcher — written as that matcher was, so that
 * "document" keeps meaning exactly what it meant.
 *
 * A document gets the reachability gate, `x-pathname` and the `503` rewrite.
 * Everything else the middleware now sees — public files, `/robots.txt`,
 * `/llms.txt`, `/sitemap.xml` and its files, `/manifest.webmanifest`, `/_next/image` — is there for the
 * response header alone and must not be gated: an image is not a page, and
 * rewriting one to the outage notice would answer a `<img>` with HTML.
 */
const DOCUMENT_PATH =
  /^\/((?!_next\/static|_next\/image|favicon.ico|manifest.webmanifest|robots.txt|sitemap.xml|.*\.(?:png|jpg|jpeg|gif|svg|webp|ico|css|js|map|woff|woff2|ttf|eot)$).*)$/;

/**
 * The files the storefront has come to serve since, at addresses that
 * matcher took for documents because nothing was there. Exact addresses, kept
 * apart from the pattern so that the pattern stays the matcher it was.
 *
 * `/llms.txt` (`app/llms.txt/route.ts`) is handled as `/robots.txt` is. Gated
 * as a document, a process holding the channel's last-known `llms.txt` would
 * answer the outage notice — a web page — instead of serving it while the
 * backend is down.
 */
const FILES_SINCE: ReadonlySet<string> = new Set(['/llms.txt']);

/**
 * The route handlers that are not pages and must not be treated as one, at
 * exact addresses. Issue #1279: the two ends of a federated customer sign-in
 * (`app/auth/federated/start/route.ts`, `app/auth/federated/complete/route.ts`)
 * answer a redirect, never a page. As documents they would be prefixed with a
 * language, and on a store closed to anonymous visitors the returning buyer —
 * who has no session until `complete` sets it — would be sent to the sign-in
 * page instead of being signed in. Both stay channel-stamped like any file.
 */
const HANDLERS_SINCE: ReadonlySet<string> = new Set([
  '/auth/federated/start',
  '/auth/federated/complete',
  // Issue #3912 — the two ends of a support session on the storefront's own host
  // (`app/auth/impersonation/complete/route.ts`, `app/auth/impersonation/end/route.ts`),
  // for the reason above: the arriving administrator has no session until `complete` sets it.
  '/auth/impersonation/complete',
  '/auth/impersonation/end',
]);

/**
 * The sitemap's files (`specs/217-sitemap-index/`): `/sitemap-<type>-<n>.xml` at the root, which
 * `next.config.js` rewrites to `app/seo-sitemaps/[file]/route.ts`, and that route itself. Files,
 * as `/sitemap.xml` is: no language prefix, no outage notice. The name rule is
 * `SITEMAP_FILE_NAME_RE`, written out so this file keeps no value import.
 */
const SITEMAP_FILE_PATH = /^\/(?:seo-sitemaps\/)?sitemap-[a-z][a-z0-9]{1,23}(?:-[1-9][0-9]{0,4})?\.xml$/;

/** Whether `pathname` is a document rather than a file. See {@link DOCUMENT_PATH}. */
export function isStorefrontDocumentPath(pathname: string): boolean {
  return (
    !FILES_SINCE.has(pathname) &&
    !HANDLERS_SINCE.has(pathname) &&
    !SITEMAP_FILE_PATH.test(pathname) &&
    DOCUMENT_PATH.test(pathname)
  );
}

/** Whether `path` is language-neutral (url-shape §4): a neutral segment or a file at the root. */
export function isStorefrontLanguageNeutral(path: string): boolean {
  const end = path.slice(1).search(/[/?#]/);
  const first = end === -1 ? path.slice(1) : path.slice(1, end + 1);
  if (NEUTRAL.has(first)) return true;
  // A file at the root (`/robots.txt`, `/favicon.ico`, `/sitemap.xml`): not a page.
  return end === -1 && first.includes('.');
}

/** The first segment of a root-relative path and the rest (`/` when nothing follows). */
export function splitFirstPathSegment(pathname: string): { first: string; rest: string } {
  const slash = pathname.indexOf('/', 1);
  if (slash === -1) return { first: pathname.slice(1), rest: '/' };
  return { first: pathname.slice(1, slash), rest: pathname.slice(slash) };
}

/** `/` + prefix + rest, without a trailing slash for the home page. */
export function underUrlPrefix(prefix: string, rest: string): string {
  if (rest === '/' || rest === '') return `/${prefix}`;
  if (rest.startsWith('/?') || rest.startsWith('/#')) return `/${prefix}${rest.slice(1)}`;
  return `/${prefix}${rest}`;
}

/** The raw query without any `lang` parameter, other parameters kept verbatim and in order. */
export function storefrontQueryWithoutLang(search: string): { query: string; lang: string[] } {
  const raw = search.startsWith('?') ? search.slice(1) : search;
  if (raw === '') return { query: '', lang: [] };
  const kept: string[] = [];
  const lang: string[] = [];
  for (const pair of raw.split('&')) {
    if (pair === '') continue;
    const eq = pair.indexOf('=');
    const name = safeDecode(eq === -1 ? pair : pair.slice(0, eq));
    if (name === 'lang') {
      lang.push(safeDecode(eq === -1 ? '' : pair.slice(eq + 1)));
    } else {
      kept.push(pair);
    }
  }
  return { query: kept.length === 0 ? '' : `?${kept.join('&')}`, lang };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
}

/** A channel language matching `tag`: exact (case-insensitive), then primary subtag. */
export function matchChannelUrlLanguage(
  tag: string | null | undefined,
  among: readonly ChannelUrlLanguage[],
): ChannelUrlLanguage | undefined {
  if (!tag) return undefined;
  const wanted = tag.trim().toLowerCase();
  if (wanted === '') return undefined;
  const exact = among.find((l) => l.languageCode.toLowerCase() === wanted);
  if (exact) return exact;
  const primary = wanted.split('-')[0];
  return among.find((l) => l.languageCode.split('-')[0]!.toLowerCase() === primary);
}

/** The channel's URL languages, as the public channel read answers them. */
export interface StorefrontPathLanguages {
  readonly languages: readonly ChannelUrlLanguage[];
  readonly aliases: readonly ChannelUrlLanguageAlias[];
}

/** The language a path names, or what is left to choose from when it names none. */
export type StorefrontPathLanguage =
  /** The channel has no URL language. */
  | { readonly kind: 'none' }
  /** Row 1 / row 2: a channel prefix. `segment` is it as written, `rest` the path after it. */
  | { readonly kind: 'prefix'; readonly language: ChannelUrlLanguage; readonly segment: string; readonly rest: string }
  /** Row 3: a split alias, with its languages in channel order; at least one. */
  | { readonly kind: 'alias'; readonly variants: readonly ChannelUrlLanguage[]; readonly rest: string }
  /** Row 4: no prefix, and a `lang` parameter naming a channel language. `query` is the rest of the query. */
  | { readonly kind: 'query'; readonly language: ChannelUrlLanguage; readonly logicalPath: string; readonly query: string }
  /** Row 4: no prefix, and nothing in the address names a language. */
  | { readonly kind: 'unnamed'; readonly defaultLanguage: ChannelUrlLanguage; readonly logicalPath: string; readonly query: string };

/**
 * What `pathname` and `search` (with its `?`, or `''`) say about the language of a document
 * request. The caller has already set aside files ({@link isStorefrontDocumentPath}) and
 * language-neutral paths ({@link isStorefrontLanguageNeutral}).
 */
export function parseStorefrontPathLanguage(
  pathname: string,
  search: string,
  { languages, aliases }: StorefrontPathLanguages,
): StorefrontPathLanguage {
  const defaultLanguage = languages.find((l) => l.isDefault) ?? languages[0];
  if (defaultLanguage === undefined) return { kind: 'none' };
  const { first, rest } = splitFirstPathSegment(pathname);
  const lower = first.toLowerCase();

  const prefixed = lower === '' ? undefined : languages.find((l) => l.prefix === lower);
  if (prefixed !== undefined) return { kind: 'prefix', language: prefixed, segment: first, rest };

  const alias = lower === '' ? undefined : aliases.find((a) => a.alias === lower);
  if (alias !== undefined) {
    const variants = alias.languageCodes
      .map((code) => languages.find((l) => l.languageCode === code))
      .filter((l): l is ChannelUrlLanguage => l !== undefined);
    if (variants.length > 0) return { kind: 'alias', variants, rest };
  }

  const logicalPath = pathname === '' ? '/' : pathname;
  const { query, lang } = storefrontQueryWithoutLang(search);
  const named = lang.map((value) => matchChannelUrlLanguage(value, languages)).find((l) => l !== undefined);
  return named !== undefined
    ? { kind: 'query', language: named, logicalPath, query }
    : { kind: 'unnamed', defaultLanguage, logicalPath, query };
}
