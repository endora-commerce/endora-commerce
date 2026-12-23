import { canonicalLandingFilters, landingFilterSignature, requestLandingSignature } from '@endora-commerce/contracts/filter-landing-page-signature';
import type { CategoryKeyResolution } from '@endora-commerce/contracts';
import { getCategoryLandingPages, type CategoryLandingPage } from '../api/filter-landing-pages';
import { resolveCategoryKey } from '../api/catalog';
import type { RequestContext } from '../api/client';
import type { ModulePresenceSet } from '../api/module-presence';
import { parseCatalogPriceQuery } from '../catalog-price-query';
import { collectAttributeFilters } from './listing-query';
import { listingSearchParams, readListingPageRequest, withListingQuery, type ListingSearchParams } from './listing-page';

/**
 * Which filter state of a category has a page of its own (`specs/218-filter-landing-pages/` FR-014,
 * FR-015): compared as a set, by the signature the backend stored.
 */

/**
 * The address of the landing page a set of filter values equals, or `null`: what the listing's links and
 * the landing page's own redirect ask. Only a landing page's address, whatever a backend answered.
 */
export function landingHrefOf(pages: readonly CategoryLandingPage[]): (selected: Readonly<Record<string, readonly string[]>>) => string | null {
  const paths = new Map(pages.filter((page) => isLandingPagePath(page.path)).map((page) => [page.signature, page.path]));
  return (selected) => {
    const signature = requestLandingSignature({ attributeFilters: selected, hasPriceBound: false });
    return signature === null ? null : (paths.get(signature) ?? null);
  };
}

/** One redirect: where to, and whether permanently (308) or not (307). */
export interface ListingRedirect {
  readonly path: string;
  readonly permanent: boolean;
}

/** `/c/<category>/<landing>` under an optional language prefix: the only shape a landing redirect follows. */
export function isLandingPagePath(path: string): boolean {
  return /^(\/[a-z]{2,3}(-[a-z0-9]{1,8})*)?\/c\/[^/\\?#]+\/[^/\\?#]+$/.test(path);
}

/** The query without the filters the landing page stands for, in the request's order. */
function withoutAttributeFilters(query: URLSearchParams): URLSearchParams {
  const kept = new URLSearchParams();
  for (const [name, value] of query) if (!/^filter\[attr\.[^\]]+\]$/.test(name)) kept.append(name, value);
  return kept;
}

/**
 * The query of the category state a landing address with filters of its own in the query asks for, or
 * `null` where it asks for nothing beyond the landing page (spec.md § Edge Cases): the page's filters
 * plus the request's. A price bound counts, as a landing page has none. Everything else is kept,
 * except `cursor` and `page`: they name a place in the landing page's listing.
 */
export function narrowedLandingState(
  own: Readonly<Record<string, readonly string[]>>,
  search: ListingSearchParams,
): { readonly filters: Record<string, string[]>; readonly hasPriceBound: boolean; readonly query: URLSearchParams } | null {
  const { minPrice, maxPrice } = parseCatalogPriceQuery(search);
  const hasPriceBound = minPrice !== undefined || maxPrice !== undefined;
  const asked = [...Object.entries(own), ...Object.entries(collectAttributeFilters(search))].map(([attributeKey, values]) => ({ attributeKey, values }));
  const combined = canonicalLandingFilters(asked);
  const ownFilters = Object.entries(own).map(([attributeKey, values]) => ({ attributeKey, values }));
  if (!hasPriceBound && landingFilterSignature(combined) === landingFilterSignature(ownFilters)) return null;
  const query = withoutAttributeFilters(listingSearchParams(search));
  query.delete('cursor');
  query.delete('page');
  return { filters: Object.fromEntries(combined.map(({ attributeKey, values }) => [attributeKey, [...values]])), hasPriceBound, query };
}

/**
 * The redirect of a category request whose filters equal a landing page's, or `null`: to the landing
 * page's address, every parameter that is not a filter carried over.
 *
 * One request takes one redirect: a category key that itself redirects is taken in the same hop, and
 * so is what the landing page would do with the request's `page` (spec 221 FR-004) — page N of a
 * numbered landing page is kept, which on the filtered category it is not. The answer is temporary
 * when any part is. It never fails and never answers "not found": whatever cannot be read
 * here is the category page's to answer, as without landing pages.
 */
export async function landingRedirectFor(input: {
  readonly key: string;
  readonly search: ListingSearchParams;
  readonly attributeFilters: Readonly<Record<string, readonly string[]>>;
  readonly hasPriceBound: boolean;
  readonly ctx: RequestContext;
  readonly modules: ModulePresenceSet;
}): Promise<ListingRedirect | null> {
  const signature = requestLandingSignature(input);
  if (signature === null || !input.modules.isPresent('filter_landing_pages')) return null;
  const { param } = readListingPageRequest(input.search, { textQuery: false, landingPage: true });
  if (param.kind === 'not-found') return null;
  let resolution: CategoryKeyResolution;
  let permanent = param.kind === 'redirect' ? param.permanent : true;
  try {
    resolution = await resolveCategoryKey(input.key, input.ctx);
    if (resolution.kind === 'redirect') {
      permanent = permanent && resolution.permanent;
      resolution = await resolveCategoryKey(resolution.key, input.ctx);
    }
  } catch {
    return null;
  }
  if (resolution.kind !== 'category') return null;
  const pages = await getCategoryLandingPages(resolution.categoryId, input.ctx, input.modules);
  const path = pages.find((page) => page.signature === signature)?.path;
  if (path === undefined || !isLandingPagePath(path)) return null;
  const query = param.kind === 'redirect' ? new URLSearchParams(param.query.toString()) : listingSearchParams(input.search);
  return { path: withListingQuery(path, withoutAttributeFilters(query)), permanent };
}
