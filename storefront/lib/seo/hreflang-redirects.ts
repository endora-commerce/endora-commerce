import { matchRedirect, type CompiledRedirectMap, type RedirectRequest } from '@endora-commerce/contracts/url-redirect-matcher';
import { isLanguageNeutral, parseLocalePath, type UrlLanguageState } from '../i18n/locale-path';
import { createRedirectMapReader, type RedirectMapRead } from '../redirects/redirect-map';
import { PROCESS_READER_DEPS } from './crawler-policy';
import { getServerContext } from '../server-context';
import { pairedAlternates } from './paired-alternates';

/**
 * Issue #3041 — a page's `hreflang` alternates name no address that a **public** URL redirect rule
 * covers. A search engine ignores a language link that redirects, and the sitemap already leaves
 * such an address out (`specs/213-url-redirects/` FR-038), so without this the head and the sitemap
 * would disagree about which languages a page has.
 *
 * ## Asked of the same map, with the same matcher
 *
 * The channel's public compiled map, through `matchRedirect` — what the middleware applies to a
 * request and what the backend's sitemap filter (`urlRedirectMapPort.redirectSources`) applies to
 * an address. A lazy rule over a live page is not in the public map and does not fire on it, so its
 * address stays, as in the sitemap (ruling R2). Each alternate is matched as the middleware matches
 * a request for it: its raw path, and its language from the storefront's locale parse.
 *
 * ## What is dropped
 *
 *  * every language whose address a rule covers;
 *  * the `x-default` when the default language is dropped (217's sitemap rule), or when a rule
 *    covers the unprefixed address itself;
 *  * all of them when one language or none is left: a page that names only itself has no pairing.
 *
 * Nothing else changes: when nothing is covered the alternates come back as given, and the
 * canonical is never this module's to touch.
 *
 * ## A render never waits for it
 *
 * The map is read through this runtime's own copy, on `createChannelCache`'s terms (15 s freshness,
 * conditional GET, an outage keeps the last map). A copy that knows nothing yet would wait for its
 * first read; a page head does not: the read is given {@link ALTERNATES_MAP_BUDGET_MS}, and a map
 * that has not answered by then — or cannot be read — leaves the alternates as they were before
 * this module existed. The read goes on and serves the next render.
 */

/** How long a render waits for the map: the crawler-policy cache's refresh budget, never more. */
export const ALTERNATES_MAP_BUDGET_MS = 150;

type Alternates = Readonly<Record<string, string>>;
type LanguageFacts = Pick<UrlLanguageState, 'languages' | 'aliases'>;

const X_DEFAULT = 'x-default';

/** The path and query of an alternate, absolute or root-relative. */
function addressOf(url: string): { pathname: string; search: string } | null {
  try {
    const parsed = new URL(url, 'http://storefront.invalid');
    return { pathname: parsed.pathname, search: parsed.search };
  } catch {
    return null;
  }
}

/** The matcher's prefix is a path prefix: `/en`, or `''` for an unprefixed language. */
function pathPrefix(prefix: string): string {
  return prefix === '' ? '' : `/${prefix}`;
}

/**
 * What the middleware asks the map about a request for `pathname`. A path that renders carries its
 * language; one the storefront first sends to a language (the unprefixed `x-default` of a prefixed
 * default) carries the language it is sent to, as the middleware's `ruleLanguage` does.
 */
function requestFor(pathname: string, search: string, facts: LanguageFacts): RedirectRequest {
  if (facts.languages.length === 0 || isLanguageNeutral(pathname)) return { rawPath: pathname, search, language: null };
  const parsed = parseLocalePath({ pathname, search, acceptLanguage: null, langCookie: null, languages: facts.languages, aliases: facts.aliases });
  if (parsed.kind === 'render') {
    return { rawPath: pathname, search, language: { code: parsed.languageCode, logicalPath: parsed.logicalPath, prefix: pathPrefix(parsed.prefix) } };
  }
  // Sent to the default language: the same logical path under its prefix.
  const fallback = facts.languages.find((l) => l.isDefault) ?? facts.languages[0];
  if (fallback === undefined) return { rawPath: pathname, search, language: null };
  return {
    rawPath: pathname,
    search,
    language: { code: fallback.languageCode, logicalPath: pathname, prefix: fallback.prefixed ? pathPrefix(fallback.prefix) : '' },
  };
}

/** Whether a request for `url` would be redirected or answered "gone" by `map`. */
function covered(map: CompiledRedirectMap, url: string, facts: LanguageFacts): boolean {
  const address = addressOf(url);
  if (address === null) return false;
  return matchRedirect(map, requestFor(address.pathname, address.search, facts)) !== null;
}

/** The alternates less those `map` covers (see the module doc). */
export function dropRedirectedAlternates<T extends Alternates | undefined>(
  map: CompiledRedirectMap | null,
  languages: T,
  facts: LanguageFacts,
): T | Record<string, string> | undefined {
  if (languages === undefined || map === null || map.rules.id.length === 0) return languages;
  const defaultLanguage = (facts.languages.find((l) => l.isDefault) ?? facts.languages[0])?.languageCode;
  const kept: Record<string, string> = {};
  let dropped = false;
  for (const [language, url] of Object.entries(languages)) {
    if (language === X_DEFAULT) continue;
    if (covered(map, url, facts)) dropped = true;
    else kept[language] = url;
  }
  const xDefault = languages[X_DEFAULT];
  if (xDefault !== undefined) {
    const defaultDropped = defaultLanguage !== undefined && languages[defaultLanguage] !== undefined && kept[defaultLanguage] === undefined;
    if (defaultDropped || covered(map, xDefault, facts)) dropped = true;
    else kept[X_DEFAULT] = xDefault;
  }
  if (!dropped) return languages;
  const remaining = Object.keys(kept).filter((language) => language !== X_DEFAULT).length;
  return remaining <= 1 ? undefined : kept;
}

export interface AlternatesFilterDeps {
  /** The channel's public map, or `null`. Never rejects. */
  readonly readMap: (channelCode: string | undefined) => Promise<CompiledRedirectMap | null>;
  readonly delay: (ms: number) => Promise<void>;
}

export type AlternatesFilter = <T extends Alternates | undefined>(
  languages: T,
  input: { readonly channelCode: string | undefined; readonly state: LanguageFacts },
) => Promise<T | Record<string, string> | undefined>;

/** The filter over `deps`: the map within {@link ALTERNATES_MAP_BUDGET_MS}, else the alternates as given. */
export function createAlternatesFilter(deps: AlternatesFilterDeps): AlternatesFilter {
  return async (languages, { channelCode, state }) => {
    if (languages === undefined) return languages;
    const map = await Promise.race([
      deps.readMap(channelCode).catch(() => null),
      deps.delay(ALTERNATES_MAP_BUDGET_MS).then(() => null),
    ]);
    return dropRedirectedAlternates(map, languages, state);
  };
}

/**
 * Whether a page may redirect to `url`, another address of its own (issue #3211): only when no public
 * rule covers that address, because the rule may lead straight back here. A map that cannot be read
 * within {@link ALTERNATES_MAP_BUDGET_MS} counts as a rule; a channel without redirects has none.
 */
export async function mayRedirectTo(
  url: string,
  facts: LanguageFacts,
  read: Promise<RedirectMapRead>,
  delay: (ms: number) => Promise<void>,
): Promise<boolean> {
  const known = await Promise.race([
    read.catch(() => ({ kind: 'unknown' }) as const),
    delay(ALTERNATES_MAP_BUDGET_MS).then(() => ({ kind: 'unknown' }) as const),
  ]);
  if (known.kind === 'none') return true;
  return known.kind === 'map' && !covered(known.map, url, facts);
}

const reader = createRedirectMapReader(PROCESS_READER_DEPS);
const processFilter = createAlternatesFilter({ readMap: (channelCode) => reader.read(channelCode), delay: PROCESS_READER_DEPS.delay });

/** {@link mayRedirectTo} for the request being rendered, on its sales channel. */
export async function mayRedirectWithinPage(url: string): Promise<boolean> {
  const { ctx, urlState } = await getServerContext();
  return mayRedirectTo(url, urlState, reader.readKnown(ctx?.salesChannelCode), PROCESS_READER_DEPS.delay);
}

/**
 * A page's `alternates.languages` for the request being rendered, less the addresses a public URL
 * redirect rule covers on its sales channel. Every page that writes `hreflang` passes them here.
 *
 * Issue #3208 — and none at all unless two languages or more are left, map or no map, as the sitemap
 * writes no alternates for a page listed in one language (`paired-alternates.ts`).
 */
export async function withoutRedirectedAlternates<T extends Alternates | undefined>(
  languages: T,
): Promise<T | Record<string, string> | undefined> {
  if (languages === undefined) return languages;
  // The request's sales channel: the one the middleware stamped, else the channel the server
  // context resolved — the same channel the middleware's copy of the map is read for.
  const { ctx, urlState } = await getServerContext();
  if (urlState.languages.length === 0) return pairedAlternates(languages);
  return pairedAlternates(await processFilter(languages, { channelCode: ctx?.salesChannelCode, state: urlState }));
}
