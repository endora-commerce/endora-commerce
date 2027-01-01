import {
  isStorefrontDocumentPath,
  isStorefrontLanguageNeutral,
  parseStorefrontPathLanguage,
  type ChannelUrlLanguage,
  type ChannelUrlLanguageAlias,
} from '@endora-commerce/contracts';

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

const prefixOf = (language: ChannelUrlLanguage): string => (language.prefixed ? `/${language.prefix}` : '');

/**
 * The languages a request for `pathname` (no query) is matched with on a channel (ruling Q1): the
 * parse the storefront's `parseLocalePath` is built on, without the `lang` cookie and Accept-Language. Where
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
  if (!isStorefrontDocumentPath(path) || isStorefrontLanguageNeutral(path)) return [null];
  const parsed = parseStorefrontPathLanguage(path, search, { languages, aliases: channel.aliases });
  switch (parsed.kind) {
    case 'none':
      return [null];
    case 'prefix': {
      const { language, rest } = parsed;
      if (language.prefixed) return [{ code: language.languageCode, prefix: `/${language.prefix}`, logicalPath: rest }];
      // The storefront answers `308` to the rest; each re-parse drops a segment, so it ends.
      return hopLanguages(rest, channel, search);
    }
    case 'alias':
      return parsed.variants.map((v) => ({ code: v.languageCode, prefix: `/${v.prefix}`, logicalPath: parsed.rest }));
    case 'query':
      // The storefront moves to an explicit `?lang=` in both settings branches (307 or 308), and drops it.
      return [{ code: parsed.language.languageCode, prefix: prefixOf(parsed.language), logicalPath: parsed.logicalPath }];
    case 'unnamed': {
      const { defaultLanguage, logicalPath } = parsed;
      const candidates = defaultLanguage.prefixed
        ? [defaultLanguage, ...languages.filter((l) => l !== defaultLanguage)]
        : [defaultLanguage];
      return candidates.map((l) => ({ code: l.languageCode, prefix: prefixOf(l), logicalPath }));
    }
  }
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
