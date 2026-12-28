/**
 * Issue #3208 — a page's `hreflang` alternates are written only when they pair two or more language
 * versions, as the sitemap writes them: a sitemap entry carries `xhtml:link` alternates only when
 * the page is listed in two languages or more (`packages/modules/seo` sitemap renderer), and a page
 * that names only itself, with or without an `x-default`, tells a search engine nothing a canonical
 * does not. Without this the head of a page in one language named that language and `x-default`
 * while its sitemap entry named none, and search engines compare the two.
 *
 * Applied last, after every rule that removes a language (a redirect rule over its address, a
 * language version kept out of search): what counts is what is left.
 */

const X_DEFAULT = 'x-default';

/** `languages` when they name two or more languages besides `x-default`, else `undefined`. */
export function pairedAlternates<T extends Readonly<Record<string, string>>>(languages: T | null | undefined): T | undefined {
  if (languages === null || languages === undefined) return undefined;
  const count = Object.keys(languages).filter((language) => language !== X_DEFAULT).length;
  return count >= 2 ? languages : undefined;
}
