/**
 * The one resolver of a page's robots, canonical and language alternates —
 * `specs/220-page-robots-canonical/contracts/page-head-resolution.md` §2, §3, §6.
 *
 * **Pure and synchronous.** This file imports nothing, so the reference storefront and any custom
 * storefront apply the same decision table at no bundle cost. It is held by the shared vectors in
 * `seo-page-head.vectors.ts`.
 *
 * The channel's *Default robots* (layer D) is not an input: the storefront middleware adds it to
 * every response on top of this answer, and it never adds or removes a canonical or an alternate.
 */

/** A robots pair; `{ index: true, follow: true }` restricts nothing. */
export interface PageHeadRobots {
  readonly index: boolean;
  readonly follow: boolean;
}

/** The page's own directives at the request's (channel, language), as `seo` answers them. */
export interface PageHeadDirectives {
  /** P at the request's (channel, language); `null` = no page-level directive. */
  readonly robots: PageHeadRobots | null;
  /** The active override target's bare address in the request's language; `null` = none/inactive. */
  readonly canonicalPath: string | null;
  /** Excluded language versions of the entity on the channel (language codes). */
  readonly excludedLanguages: readonly string[];
  /** The channel's default language, for `x-default`. */
  readonly defaultLanguage: string;
}

export interface PageHeadInput {
  /** S: the state's own canonical and alternates (keys: language codes and `x-default`). */
  readonly own: { readonly canonical: string; readonly languages?: Readonly<Record<string, string>> };
  /** R: the route declares the page `noindex` (`/search`, `/catalog?q=…`). */
  readonly routeNoindex?: boolean;
  /** E: an empty landing page version. */
  readonly emptyLanding?: boolean;
  /** F: the listing's filter threshold says `noindex`. */
  readonly listingNoindex?: boolean;
  /** P and C; `null` when `seo` is off, the backend is older, or the surface has no entity. */
  readonly directives: PageHeadDirectives | null;
}

export interface PageHead {
  /** The page's own meta; `null` = emit none (index, follow). Never `index: true` with a restriction source. */
  readonly robots: PageHeadRobots | null;
  readonly canonical: string | null;
  readonly languages: Readonly<Record<string, string>> | null;
}

/** §2 / §3. Total, pure, deterministic; held by the shared vectors. */
export function resolvePageHead(input: PageHeadInput): PageHead {
  const directives = input.directives;
  const pageRobots = directives?.robots ?? null;
  const noindex =
    input.routeNoindex === true || input.emptyLanding === true || input.listingNoindex === true || pageRobots?.index === false;
  // P's `nofollow` is added in every case; *Index, follow* is no page-level directive (C-2).
  const nofollow = pageRobots?.follow === false;

  if (noindex) return { robots: { index: false, follow: !nofollow }, canonical: null, languages: null };

  const robots = nofollow ? { index: true, follow: false } : null;
  const target = directives?.canonicalPath ?? null;
  if (target !== null) return { robots, canonical: target, languages: null };

  const languages = input.own.languages;
  return {
    robots,
    canonical: input.own.canonical,
    languages: languages === undefined ? null : withoutExcluded(languages, directives),
  };
}

const X_DEFAULT = 'x-default';

/**
 * §2: the alternates minus the excluded language versions; `x-default` goes with the channel's
 * default language; none when nothing but `x-default` would remain. Nothing removed ⇒ the
 * alternates exactly as given (FR-013).
 */
function withoutExcluded(
  languages: Readonly<Record<string, string>>,
  directives: PageHeadDirectives | null,
): Readonly<Record<string, string>> | null {
  if (directives === null || directives.excludedLanguages.length === 0) return languages;
  const excluded = new Set(directives.excludedLanguages);
  const dropDefault = excluded.has(directives.defaultLanguage);
  const kept: Record<string, string> = {};
  let removed = false;
  let languageKept = false;
  for (const [key, path] of Object.entries(languages)) {
    if (key === X_DEFAULT ? dropDefault : excluded.has(key)) {
      removed = true;
      continue;
    }
    kept[key] = path;
    if (key !== X_DEFAULT) languageKept = true;
  }
  if (!removed) return languages;
  return languageKept ? kept : null;
}
