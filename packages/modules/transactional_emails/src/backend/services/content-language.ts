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

/** The first stored tag that is `language` itself, then one of the same primary language. */
function inLanguage(languages: readonly string[], language: string): string | null {
  if (languages.includes(language)) return language;
  const primary = translationLanguageOf(language);
  if (primary === null) return null;
  return languages.find((stored) => translationLanguageOf(stored) === primary) ?? null;
}

function acrossScopes<S extends string>(
  sources: ReadonlyArray<ContentLanguageSource<S>>,
  language: string,
): ContentLanguagePick<S> | null {
  for (const source of sources) {
    const answered = inLanguage(source.languages, language);
    if (answered !== null) return { scope: source.scope, language: answered };
  }
  return null;
}

/**
 * Language beats scope. `sources` are asked in their order — the channel's
 * bodies, the global ones, the shipped default — and:
 *
 *   1. the reader's language across every source: the exact tag, then a tag of
 *      the same primary language (`de-AT` reads a `de-DE` body). Skipped when
 *      that primary language is not an enabled translation language;
 *   2. English across every source, `en-US` first;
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

/** The content languages one sales channel offers: its default and its list. */
export interface ChannelContentLanguages {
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
