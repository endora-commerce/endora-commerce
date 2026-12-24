import {
  FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS,
  type StorefrontCategoryLandingIndex,
  type StorefrontLandingResolution,
} from '@endora-commerce/contracts';
import { apiGet, StorefrontApiError, type FetchOptions, type RequestContext } from './client';
import type { ModulePresenceSet } from './module-presence';

/**
 * Filter landing pages (`specs/218-filter-landing-pages/contracts/storefront-api.md` §2 – §5): a
 * category with a fixed set of filter values, at an address of its own.
 *
 * Both reads are anonymous and shared: they hold nothing about the visitor. The channel and the
 * language ride in the query, so the Data Cache keeps one answer per (channel, language). The module
 * drops its own tags after each write; `catalog:categories` drops them with the category's key.
 */

const MODULE = 'filter_landing_pages';
const BASE = '/api/v1/storefront/filter-landing-pages';

/** One of a category's landing pages, as the links and the redirect need it. */
export type CategoryLandingPage = StorefrontCategoryLandingIndex['landingPages'][number];

function cacheOptions(categoryId: string): FetchOptions {
  return {
    revalidate: 300,
    tags: [FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.all, FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.category(categoryId), 'catalog:categories'],
  };
}

function scope(ctx: RequestContext): URLSearchParams {
  const query = new URLSearchParams();
  if (ctx.salesChannelCode) query.set('channel', ctx.salesChannelCode);
  if (ctx.locale) query.set('language', ctx.locale);
  return query;
}

/**
 * The category's landing pages served in the request's language, in the operator's order.
 *
 * **Never fails the page.** They are an addition to a listing: with the module off, not asked for;
 * after a failed read, none — the category then shows its ordinary filtered listing.
 */
export async function getCategoryLandingPages(
  categoryId: string,
  ctx: RequestContext,
  modules: ModulePresenceSet,
): Promise<readonly CategoryLandingPage[]> {
  if (!modules.isPresent(MODULE)) return [];
  try {
    const query = scope(ctx).toString();
    const res = await apiGet<{ data: StorefrontCategoryLandingIndex }>(
      `${BASE}/categories/${encodeURIComponent(categoryId)}${query ? `?${query}` : ''}`,
      ctx,
      cacheOptions(categoryId),
    );
    return Array.isArray(res.data?.landingPages) ? res.data.landingPages : [];
  } catch {
    return [];
  }
}

/**
 * What the address segment `slug` names under the category, or `null` for no landing page: the module
 * off (here or as the backend's `503 MODULE_DISABLED`), or a slug of none (`404`, and `414` for one
 * over the server's length cap). The segment goes as the visitor sent it; the backend normalises it.
 *
 * **Any other failure is thrown.** This read decides whether the address exists, and "not found" for
 * a backend that did not answer would tell a search engine to drop the page.
 */
export async function resolveLandingPage(
  categoryId: string,
  slug: string,
  ctx: RequestContext,
  modules: ModulePresenceSet,
): Promise<StorefrontLandingResolution | null> {
  if (!modules.isPresent(MODULE)) return null;
  const query = scope(ctx);
  query.set('categoryId', categoryId);
  query.set('slug', slug);
  try {
    return (await apiGet<{ data: StorefrontLandingResolution }>(`${BASE}/resolve?${query.toString()}`, ctx, cacheOptions(categoryId))).data;
  } catch (error) {
    if (error instanceof StorefrontApiError && (error.status === 404 || error.status === 414 || error.code === 'MODULE_DISABLED')) return null;
    throw error;
  }
}
