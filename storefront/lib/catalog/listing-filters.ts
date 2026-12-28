import type { FilterDefinition } from '@endora-commerce/contracts';
import { getFilters, type ListingNarrowing } from '../api/catalog';
import { StorefrontApiError, type RequestContext } from '../api/client';
import { BackendReadTimeoutError } from '../api/read-timeout';

/**
 * The filters of a listing with their counts, or `null` when the backend could not count them in
 * time: the products are what the visitor came for, so the page shows them without the counts and
 * says so (`FilterPanel`). `null` is never `[]`, which means that the listing has nothing to filter by.
 *
 * Only a failing backend is read this way. A refusal (`4xx`) and a defect of this application still
 * fail the page.
 */
export async function getListingFilters(ctx: RequestContext, narrowing: ListingNarrowing): Promise<FilterDefinition[] | null> {
  try {
    return await getFilters(ctx, narrowing);
  } catch (err) {
    const backendFailed = err instanceof BackendReadTimeoutError || (err instanceof StorefrontApiError && err.status >= 500);
    if (!backendFailed) throw err;
    console.warn(JSON.stringify({ level: 'warn', msg: 'storefront listing shown without filter counts', error: err.message }));
    return null;
  }
}
