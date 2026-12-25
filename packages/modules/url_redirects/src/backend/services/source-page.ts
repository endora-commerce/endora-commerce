import {
  channelUrlLanguageAliases,
  channelUrlLanguages,
  highestCaptureReference,
  joinSegments,
  normalizeRequestPath,
  storefrontPagePath,
  type ChannelUrlFacts,
  type UrlRedirectRuleInput,
} from '@endora-commerce/contracts';
import { hopLanguages, type HopChannelLanguages } from './hop-language.js';

/**
 * Which page a rule's source is the address of — the one answer the compile, the rule validator, the
 * import and `rulesAtSources` give (issue #2896). The request-time matcher is the reference: a
 * language rule meets the logical path in its language, a rule without a language the address as the
 * browser sends it. So a rule without a language is on a page only where its source is the address
 * the storefront **serves** the page at, not one it only redirects from.
 */

/** A page as an address source classifies it: its language and its logical path, normalised. */
export interface PageAtSource {
  readonly languageCode: string;
  readonly logicalPath: string;
}

export interface SourcePages {
  /** The page whose served address the source is; a rule there answers instead of the page. */
  readonly served: PageAtSource | null;
  /**
   * The page the storefront's language redirect leads to from the source, when the source is not a
   * served address itself (`/c/x` where the page is at `/pl/c/x`). A rule there hides nothing, but
   * an address that ends at a page is not "not found".
   */
  readonly redirected: PageAtSource | null;
}

const NO_PAGES: SourcePages = { served: null, redirected: null };

/** The path as the compiled map keys it, or `null` where no request can have it. */
export function sourceKey(path: string, caseSensitive: boolean): string | null {
  const normalized = normalizeRequestPath(path, { caseSensitive });
  return normalized === null ? null : joinSegments(normalized.folded);
}

/** The pages of a rule's bare source; `channel` is `null` for a channel not found, where only a language rule has one. */
export function pagesAtSource(
  rule: { readonly sourcePath: string; readonly languageCode: string | null },
  channel: ChannelUrlFacts | null,
  caseSensitive: boolean,
): SourcePages {
  const source = sourceKey(rule.sourcePath, caseSensitive);
  if (source === null) return NO_PAGES;
  if (rule.languageCode !== null) return { served: { languageCode: rule.languageCode, logicalPath: source }, redirected: null };
  if (channel === null) return NO_PAGES;

  const languages: HopChannelLanguages = { urlLanguages: channelUrlLanguages(channel), aliases: channelUrlLanguageAliases(channel) };
  let redirected: PageAtSource | null = null;
  for (const hop of hopLanguages(source, languages)) {
    // A file or a language-neutral path is matched on the raw path: the unprefixed default's address, if any.
    if (hop === null) {
      return channel.prefixDefaultLanguage ? NO_PAGES : { served: { languageCode: channel.defaultLanguage, logicalPath: source }, redirected: null };
    }
    const logicalPath = sourceKey(hop.logicalPath, caseSensitive);
    if (logicalPath === null) continue;
    const page = { languageCode: hop.code, logicalPath };
    const served = sourceKey(storefrontPagePath({ path: logicalPath, languageCode: hop.code, channel }), caseSensitive);
    if (served === source) return { served: page, redirected: null };
    // The first branch is the storefront's own fallback, where it would choose by cookie or Accept-Language.
    redirected ??= page;
  }
  return { served: null, redirected };
}

/**
 * The page a live-page check asks about for a rule: the served one, and for an "only if not found"
 * rule also the page its address redirects to — such a rule waits while the address ends at a page.
 */
export function pageToCheck(rule: { readonly applies: 'always' | 'if_not_found' }, pages: SourcePages): PageAtSource | null {
  return pages.served ?? (rule.applies === 'if_not_found' ? pages.redirected : null);
}

/**
 * The pages a path target may be the address of on a channel, one per language the storefront may
 * serve it in; `null` when that cannot be said: a target with captures, a prefix rule that keeps the
 * rest, a file or a language-neutral path, the home page, or a language the channel does not serve.
 */
export function pagesAtTarget(
  rule: Pick<UrlRedirectRuleInput, 'languageCode' | 'target'>,
  channel: ChannelUrlFacts,
  caseSensitive: boolean,
): PageAtSource[] | null {
  const target = rule.target;
  if (target.kind !== 'path' || target.keepRemainder === true || highestCaptureReference(target.path) > 0) return null;
  const pathname = target.path.trim().split(/[?#]/)[0] ?? '';
  const urlLanguages = channelUrlLanguages(channel);
  let hops: { code: string; logicalPath: string }[];
  if (rule.languageCode !== null) {
    const own = urlLanguages.find((l) => l.languageCode.toLowerCase() === rule.languageCode!.toLowerCase());
    if (own === undefined) return null;
    hops = [{ code: own.languageCode, logicalPath: pathname }];
  } else {
    const parsed = hopLanguages(pathname, { urlLanguages, aliases: channelUrlLanguageAliases(channel) });
    hops = parsed.filter((hop) => hop !== null);
  }
  const pages: PageAtSource[] = [];
  for (const hop of hops) {
    const logicalPath = sourceKey(hop.logicalPath, caseSensitive);
    if (logicalPath === null || logicalPath === '/') return null;
    pages.push({ languageCode: hop.code, logicalPath });
  }
  return pages.length === 0 ? null : pages;
}
