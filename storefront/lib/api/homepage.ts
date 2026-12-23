import type { HomepageConfig } from '@endora-commerce/contracts';
import { apiGet, StorefrontApiError, type RequestContext } from './client';
import { isModuleDisabled } from './module-absence';

/**
 * Resolved storefront home-page configuration for the active sales channel.
 * `{ cmsPageSlug: null }` (built-in landing page) means there is no operator's
 * page: the setting is unconfigured, its module is switched off (feature 073),
 * or the backend has no such setting (404).
 *
 * Any other failure throws. It says nothing about which page the operator
 * chose, and the built-in page answered with 200 in its place would be indexed
 * as the shop's home page.
 */
export async function getHomepageConfig(
  ctx: RequestContext = {},
): Promise<HomepageConfig> {
  try {
    const res = await apiGet<{ data: HomepageConfig }>(
      '/api/v1/storefront/homepage',
      ctx,
      { revalidate: 300, tags: ['shop:homepage'] },
    );
    return res.data;
  } catch (err) {
    if (isModuleDisabled(err)) return { cmsPageSlug: null };
    if (err instanceof StorefrontApiError && err.status === 404) return { cmsPageSlug: null };
    throw err;
  }
}
