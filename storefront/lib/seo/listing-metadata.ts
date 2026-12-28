import { headers } from 'next/headers';
import { listingIsNoindex, type ListingSurface } from '@endora-commerce/contracts';
import { parsePriceBound } from '../catalog-price-query';
import { collectAttributeFilters } from '../catalog/listing-query';
import { listingPolicyFromHeaders } from './robots-directive';

/**
 * The robots policy of filtered listings
 * (`specs/218-filter-landing-pages/contracts/seo-listing-robots.md` §4): the one decision
 * the category page and `/catalog` share, so the two answer alike for the same state.
 *
 * A filter landing page never comes here: it is indexed whatever its number of filter values.
 */

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * Whether this state of the listing is `noindex, follow`: the channel's filter threshold, and on
 * `/catalog` a text query, which is so with no policy too. The page then returns its own title and
 * sharing card with `robots: { index: false, follow: true }` and no `alternates`: a page that asks not
 * to be indexed names no address to index instead. It writes that object itself, because
 * `check:storefront-indexability` reads a route's answer from the route. The filters and the price bounds are read
 * as the listing itself reads them, so a bound it ignores is not counted.
 */
export async function listingNoindex(surface: ListingSurface, search: SearchParams): Promise<boolean> {
  const requestHeaders = await headers();
  return listingIsNoindex(
    {
      surface,
      attributeFilters: collectAttributeFilters(search),
      hasPriceBound: parsePriceBound(search['minPrice']) !== undefined || parsePriceBound(search['maxPrice']) !== undefined,
      q: search['q'],
    },
    listingPolicyFromHeaders((name) => requestHeaders.get(name)),
  );
}
