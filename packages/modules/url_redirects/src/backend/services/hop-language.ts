import type { ChannelUrlLanguage, ChannelUrlLanguageAlias } from '@endora-commerce/contracts';

/** The language a request is matched with: the `language` of a matcher request. */
export interface HopLanguage {
  readonly code: string;
  /** `/<prefix>`, or `''` for the unprefixed default language. */
  readonly prefix: string;
  readonly logicalPath: string;
}

/** A channel's URL languages, as `channelUrlLanguages` / `channelUrlLanguageAliases` derive them. */
export interface HopChannelLanguages {
  readonly urlLanguages: readonly ChannelUrlLanguage[];
  readonly aliases: readonly ChannelUrlLanguageAlias[];
}

/**
 * Mirrors the storefront's `LANGUAGE_NEUTRAL_SEGMENTS` (`storefront/app/reserved-segments.ts`):
 * the backend cannot import the storefront, so a change there must be repeated here.
 */
const LANGUAGE_NEUTRAL_SEGMENTS: ReadonlySet<string> = new Set([
  'api',
  'pwa',
  'q',
  'offline',
  'service-unavailable',
  'robots.txt',
  'llms.txt',
  'manifest.webmanifest',
]);

/**
 * Mirrors the storefront's `isDocumentPath` (`storefront/lib/seo/robots-directive.ts`): the files
 * branch, whose requests are matched on their raw path alone.
 */
const DOCUMENT_PATH =
  /^\/((?!_next\/static|_next\/image|favicon.ico|manifest.webmanifest|robots.txt|sitemap.xml|.*\.(?:png|jpg|jpeg|gif|svg|webp|ico|css|js|map|woff|woff2|ttf|eot)$).*)$/;
const NOT_DOCUMENTS: ReadonlySet<string> = new Set(['/llms.txt', '/auth/federated/start', '/auth/federated/complete']);

function isDocumentPath(pathname: string): boolean {
  return !NOT_DOCUMENTS.has(pathname) && DOCUMENT_PATH.test(pathname);
}

function isLanguageNeutral(pathname: string): boolean {
  const end = pathname.slice(1).search(/[/?#]/);
  const first = end === -1 ? pathname.slice(1) : pathname.slice(1, end + 1);
  if (LANGUAGE_NEUTRAL_SEGMENTS.has(first)) return true;
  return end === -1 && first.includes('.');
}

function splitFirstSegment(pathname: string): { first: string; rest: string } {
  const slash = pathname.indexOf('/', 1);
  if (slash === -1) return { first: pathname.slice(1), rest: '/' };
  return { first: pathname.slice(1, slash), rest: pathname.slice(slash) };
}

const prefixOf = (language: ChannelUrlLanguage): string => (language.prefixed ? `/${language.prefix}` : '');

/**
 * The languages a request for `pathname` (no query) is matched with on a channel (ruling Q1): the
 * storefront's `parseLocalePath`, row by row, without the `lang` cookie and Accept-Language. Where
 * those would choose, every candidate is a branch, the storefront's own fallback first (the alias's
 * first variant, the default language) — a single answer, as the URL checker needs, is the first.
 *
 * - A file or a language-neutral path, or a channel without URL languages: `[null]`, the raw path
 *   alone (contracts/storefront-map.md §4.1).
 * - A prefixed language's prefix (any case): that language and the rest.
 * - The unprefixed default's prefix: the storefront answers `308` to the rest, which is re-parsed.
 * - A split alias: one branch per variant.
 * - No prefix: a `lang` query parameter naming a channel language, in either settings branch (review
 *   N4); else every channel language when the default is prefixed, else the default with no prefix.
 *
 * A trailing slash is dropped first, as the middleware does for parsing (§4.0). `search` is the
 * hop's query with its `?`, or `''`.
 */
export function hopLanguages(pathname: string, channel: HopChannelLanguages, search = ''): (HopLanguage | null)[] {
  const path = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const languages = channel.urlLanguages;
  if (languages.length === 0 || !isDocumentPath(path) || isLanguageNeutral(path)) return [null];
  const defaultLanguage = languages.find((l) => l.isDefault) ?? languages[0]!;
  const { first, rest } = splitFirstSegment(path);
  const lower = first.toLowerCase();

  const prefixed = lower === '' ? undefined : languages.find((l) => l.prefix === lower);
  if (prefixed !== undefined) {
    if (prefixed.prefixed) return [{ code: prefixed.languageCode, prefix: `/${prefixed.prefix}`, logicalPath: rest }];
    // The storefront answers `308` to the rest; each re-parse drops a segment, so it ends.
    return hopLanguages(rest, channel, search);
  }

  const alias = lower === '' ? undefined : channel.aliases.find((a) => a.alias === lower);
  if (alias !== undefined) {
    const variants = alias.languageCodes
      .map((code) => languages.find((l) => l.languageCode === code))
      .filter((l): l is ChannelUrlLanguage => l !== undefined);
    if (variants.length > 0) return variants.map((v) => ({ code: v.languageCode, prefix: `/${v.prefix}`, logicalPath: rest }));
  }

  const logicalPath = path === '' ? '/' : path;
  // The storefront moves to an explicit `?lang=` in both settings branches (307 or 308), and drops it.
  const fromQuery = langParameters(search)
    .map((value) => matchLanguage(value, languages))
    .find((l) => l !== undefined);
  if (fromQuery !== undefined) return [{ code: fromQuery.languageCode, prefix: prefixOf(fromQuery), logicalPath }];
  if (defaultLanguage.prefixed) {
    const ordered = [defaultLanguage, ...languages.filter((l) => l !== defaultLanguage)];
    return ordered.map((l) => ({ code: l.languageCode, prefix: prefixOf(l), logicalPath }));
  }
  return [{ code: defaultLanguage.languageCode, prefix: '', logicalPath }];
}

/**
 * The values of every `lang` query parameter, decoded, in order — the storefront's `withoutLang`
 * (`storefront/lib/i18n/locale-path.ts`), which the backend cannot import.
 */
function langParameters(search: string): string[] {
  const raw = search.startsWith('?') ? search.slice(1) : search;
  const out: string[] = [];
  for (const pair of raw.split('&')) {
    if (pair === '') continue;
    const eq = pair.indexOf('=');
    if (safeDecode(eq === -1 ? pair : pair.slice(0, eq)) === 'lang') out.push(safeDecode(eq === -1 ? '' : pair.slice(eq + 1)));
  }
  return out;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
}

/** A channel language matching `tag`, as the storefront's `matchLanguage`: exact (any case), then primary subtag. */
function matchLanguage(tag: string, among: readonly ChannelUrlLanguage[]): ChannelUrlLanguage | undefined {
  const wanted = tag.trim().toLowerCase();
  if (wanted === '') return undefined;
  const exact = among.find((l) => l.languageCode.toLowerCase() === wanted);
  if (exact !== undefined) return exact;
  const primary = wanted.split('-')[0];
  return among.find((l) => l.languageCode.split('-')[0]!.toLowerCase() === primary);
}

/**
 * A language rule's path target without the language prefix it starts with, or `null` when it
 * starts with none or {@link underLanguage} adds none on this channel, so that nothing is doubled.
 */
export function withoutRepeatedPrefix(target: string, languageCode: string, channel: HopChannelLanguages): string | null {
  if (underLanguage(target, languageCode, channel) === target) return null;
  const end = target.slice(1).search(/[/?#]/);
  const first = (end === -1 ? target.slice(1) : target.slice(1, end + 1)).toLowerCase();
  if (!channel.urlLanguages.some((l) => l.prefix === first) && !channel.aliases.some((a) => a.alias === first)) return null;
  const rest = end === -1 ? '' : target.slice(end + 1);
  return rest.startsWith('/') ? rest : `/${rest}`;
}

/** Where a language rule sends on a channel: its path target under its language's prefix (FR-003). */
export function underLanguage(target: string, languageCode: string, channel: HopChannelLanguages): string | null {
  const language = channel.urlLanguages.find((l) => l.languageCode.toLowerCase() === languageCode.toLowerCase());
  if (language === undefined) return null;
  if (!target.startsWith('/') || !language.prefixed) return target;
  const prefix = `/${language.prefix}`;
  if (target === '/') return prefix;
  if (target.startsWith('/?') || target.startsWith('/#')) return `${prefix}${target.slice(1)}`;
  return `${prefix}${target}`;
}
