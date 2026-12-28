import { categoryLogicalPath, type CmsPageIndexEntry } from '@endora-commerce/contracts';
import { getCategoryTree } from './api/catalog';
import type { RequestContext } from './api/client';
import { getCustomerRegistrationOptions } from './api/customer-registration';
import { getCmsPagesBySlugs } from './api/cms';
import { isModuleDisabled } from './api/module-absence';
import type { ModulePresenceSet } from './api/module-presence';

/**
 * What the footer links to that the shop's data decides. The footer is on every page, so an address
 * written into it that the shop does not serve is a broken link on every page.
 */

/**
 * The slugs the footer looks for among the channel's published CMS pages. They are never an address:
 * a page found under one is linked at the address the backend gives it in the page's language.
 * Documented for operators in the CMS guide (`packages/modules/cms/docs/cms/index.md`).
 */
export const FOOTER_PAGE_SLUGS = [
  'reklamacje',
  'dostawa',
  'certyfikaty',
  'pomoc',
  'regulamin',
  'polityka-prywatnosci',
  'cookies',
] as const;
export type FooterPageSlug = (typeof FOOTER_PAGE_SLUGS)[number];

export interface FooterLinks {
  /** The first departments the channel shows: its top-level categories, or the children of a single one. `path` without the language prefix. */
  readonly categories: ReadonlyArray<{ readonly path: string; readonly name: string }>;
  /** The address, in the page's language, of each looked-for page that is served in it. */
  readonly pages: Readonly<Partial<Record<FooterPageSlug, string>>>;
  /** The shop sells to consumers, who may withdraw from a contract (issue #905): it lets one register alone. */
  readonly consumers: boolean;
}

const CATEGORY_COUNT = 4;

/** The last segment of an address: the slug the page has in that language. */
function lastSegment(url: string): string {
  return url.split(/[?#]/, 1)[0]!.split('/').pop()!;
}

/**
 * Each looked-for page's address in `locale`. Found by its slug on the channel, else by the slug it
 * has in one of its languages; left out when it is not served in `locale`.
 */
export function footerPagesIn(index: readonly CmsPageIndexEntry[], locale: string): FooterLinks['pages'] {
  const pages: Partial<Record<FooterPageSlug, string>> = {};
  for (const slug of FOOTER_PAGE_SLUGS) {
    const page =
      index.find((entry) => entry.slug === slug) ??
      index.find((entry) => entry.alternates?.some(({ url }) => lastSegment(url) === slug));
    const here = page?.alternates?.find(({ language }) => language.toLowerCase() === locale.toLowerCase());
    if (here !== undefined) pages[slug] = here.url;
  }
  return pages;
}

/**
 * Neither read reaches the backend on every page view, on a closed channel included. A read
 * that fails leaves its links out: the footer guesses no address and never fails the page.
 */
export async function getFooterLinks(
  ctx: RequestContext,
  locale: string,
  /** The channel answers anonymous visitors. The tree is only read as one, so a closed channel is not asked. */
  anonymousAccess: boolean,
  modules: Pick<ModulePresenceSet, 'isPresent'>,
): Promise<FooterLinks> {
  const [tree, index, registration] = await Promise.all([
    anonymousAccess ? getCategoryTree(ctx).catch((err: unknown) => leftOut('categories', err)) : [],
    modules.isPresent('cms')
      ? getCmsPagesBySlugs(FOOTER_PAGE_SLUGS, ctx, anonymousAccess).catch((err: unknown) => leftOut('pages', err))
      : [],
    getCustomerRegistrationOptions(ctx, { revalidate: 300 }),
  ]);
  // One root over the whole catalogue is not a choice of departments: "Catalog" stands above it already.
  const departments = tree.length === 1 && tree[0]!.children.length > 0 ? tree[0]!.children : tree;
  return {
    categories: departments.slice(0, CATEGORY_COUNT).map(({ urlKey, name }) => ({ path: categoryLogicalPath(urlKey), name })),
    pages: footerPagesIn(index, locale),
    // Unknown is shown: a company loses nothing by the link, a consumer would lose the way in.
    consumers: registration?.allowRegistrationWithoutOrganization ?? true,
  };
}

function leftOut(what: string, err: unknown): [] {
  if (!isModuleDisabled(err)) console.warn(`[storefront] footer ${what} read failed`, err);
  return [];
}
