/**
 * Which stored body of a template e-mail — or of a block or layout it embeds —
 * answers a reader, and in which languages an operator may write one (issue
 * #2457, rulings Q1, Q2 and Q4). Pure: the callers read the rows and hand the
 * languages each scope holds.
 */

import { translationLanguageOf } from '@endora-commerce/contracts';
import { messageLanguageOf } from '@endora-commerce/platform/kernel';

/** The languages one scope holds a body in, in the order the scope is asked. */
export interface ContentLanguageSource<S extends string> {
  readonly scope: S;
  readonly languages: readonly string[];
}

/** The scope and the stored language that answered. */
export interface ContentLanguagePick<S extends string> {
  readonly scope: S;
  readonly language: string;
}

/** The English body every e-mail ships, asked for by its exact tag first. */
const ENGLISH = 'en-US';

/** The first source, in order, holding a tag `matches` accepts. */
function firstMatch<S extends string>(
  sources: ReadonlyArray<ContentLanguageSource<S>>,
  matches: (stored: string) => boolean,
): ContentLanguagePick<S> | null {
  for (const source of sources) {
    const answered = source.languages.find(matches);
    if (answered !== undefined) return { scope: source.scope, language: answered };
  }
  return null;
}

/**
 * `language` itself across every source, then a tag of the same primary
 * language across every source. Language beats scope at both levels, as the
 * translation-override resolver (#2437, `_i18n` `resolveTranslation`) walks
 * the language chain outside and the layers inside: a global `de-AT` body
 * answers a `de-AT` reader before a channel `de-DE` one.
 */
function acrossScopes<S extends string>(
  sources: ReadonlyArray<ContentLanguageSource<S>>,
  language: string,
): ContentLanguagePick<S> | null {
  const exact = firstMatch(sources, (stored) => stored === language);
  if (exact) return exact;
  const primary = translationLanguageOf(language);
  if (primary === null) return null;
  return firstMatch(sources, (stored) => translationLanguageOf(stored) === primary);
}

/**
 * Language beats scope. `sources` are asked in their order — the channel's
 * bodies, the global ones, the shipped default — and:
 *
 *   1. the reader's exact tag across every source, then a tag of the same
 *      primary language across every source (`de-AT` reads a `de-DE` body only
 *      when no source holds `de-AT`). Skipped when that primary language is not
 *      an enabled translation language;
 *   2. English the same way: `en-US` across every source, then any `en-*`;
 *   3. `safetyNet` — the e-mail's first language — across every source, by its
 *      exact tag.
 *
 * Answers the language that was found, not the one asked for, so the renderer
 * writes the e-mail in the language of the body it got; `null` when nothing fits.
 */
export function pickContentLanguage<S extends string>(
  sources: ReadonlyArray<ContentLanguageSource<S>>,
  requested: string,
  safetyNet?: string | null,
): ContentLanguagePick<S> | null {
  const primary = translationLanguageOf(requested);
  if (primary !== null && messageLanguageOf(requested) === primary) {
    const own = acrossScopes(sources, requested);
    if (own) return own;
  }
  const english = acrossScopes(sources, ENGLISH);
  if (english) return english;
  if (safetyNet) {
    for (const source of sources) {
      if (source.languages.includes(safetyNet)) return { scope: source.scope, language: safetyNet };
    }
  }
  return null;
}

/**
 * The stored body the editor opens with (issue #3241): one in the operator's language, else one in
 * the sales channel's default content language, by its exact tag before one of the same primary
 * language. Only a body that is stored and may be edited counts, so nobody starts on another
 * language's text under a wrong name. `null` when neither has one.
 */
export function openingContentLanguage(
  stored: readonly string[],
  editable: readonly string[],
  operator: string | null | undefined,
  channelDefault: string | null | undefined,
): string | null {
  const bodies = stored.filter((tag) => editable.includes(tag));
  for (const wanted of [operator, channelDefault]) {
    if (!wanted) continue;
    const pick = acrossScopes([{ scope: 'stored', languages: bodies }], wanted);
    if (pick) return pick.language;
  }
  return null;
}

/** The content languages one sales channel offers: its default and its list. */
export interface ChannelContentLanguages {
  readonly id?: string;
  /** The shop's default channel, which answers for the e-mails of all channels. */
  readonly systemDefault?: boolean;
  readonly defaultLanguage: string;
  readonly languages: readonly string[];
}

/**
 * The tags a template e-mail may be edited and stored under (ruling Q1): the
 * e-mail's own languages, then every content language of a sales channel, each
 * kept only while its primary language is an enabled translation language. Exact
 * tags, in that order, each once.
 */
export function editableContentLanguages(
  emailLanguages: readonly string[],
  channels: ReadonlyArray<ChannelContentLanguages>,
): string[] {
  const out: string[] = [];
  const offer = (tag: string): void => {
    const primary = translationLanguageOf(tag);
    if (primary === null || messageLanguageOf(tag) !== primary || out.includes(tag)) return;
    out.push(tag);
  };
  for (const tag of emailLanguages) offer(tag);
  for (const channel of channels) {
    offer(channel.defaultLanguage);
    for (const tag of channel.languages) offer(tag);
  }
  return out;
}

/**
 * The channels an e-mail block or template can be used in (issue #3776): the ones it is linked
 * to, and every channel when it is linked to none — a global block is embedded on every channel.
 */
export function channelsInUse(
  channels: ReadonlyArray<ChannelContentLanguages>,
  salesChannelIds: readonly string[],
): ChannelContentLanguages[] {
  if (salesChannelIds.length === 0) return [...channels];
  return channels.filter((channel) => channel.id !== undefined && salesChannelIds.includes(channel.id));
}

/** A tag whose primary language is an enabled translation language. */
function offerable(tag: string | undefined): tag is string {
  if (!tag) return false;
  const primary = translationLanguageOf(tag);
  return primary !== null && messageLanguageOf(tag) === primary;
}

/**
 * The platform's default content language: the shop's default channel's default language, the
 * one a template-routed e-mail is written in, while that language is enabled; else `en-US`, the
 * language every e-mail ships and the default channel is seeded with.
 */
export function platformDefaultContentLanguage(channels: ReadonlyArray<ChannelContentLanguages>): string {
  const shop = channels.find((channel) => channel.systemDefault)?.defaultLanguage;
  return offerable(shop) ? shop : ENGLISH;
}

/**
 * The languages a new e-mail block or template starts in when its creator names none (issue
 * #3776): every content language of the channels it can be used in (`inUse`), the shop's default
 * channel's first, by {@link editableContentLanguages}; the platform's default language
 * when they offer none. `all` is every channel, which says which one is the shop's default.
 */
export function initialContentLanguages(
  inUse: ReadonlyArray<ChannelContentLanguages>,
  all: ReadonlyArray<ChannelContentLanguages>,
): string[] {
  const ordered = [...inUse.filter((channel) => channel.systemDefault), ...inUse.filter((channel) => !channel.systemDefault)];
  const offered = editableContentLanguages([], ordered);
  return offered.length > 0 ? offered : [platformDefaultContentLanguage(all)];
}

/**
 * The tags an e-mail block or template holding `stored` and linked to `salesChannelIds` may be
 * written in (issue #3776): {@link editableContentLanguages} over {@link channelsInUse}.
 */
export type FragmentEditableLanguages = (
  stored: readonly string[],
  salesChannelIds: readonly string[],
) => Promise<string[]>;
