import { SEO_META_STOREFRONT_CACHE_TAGS } from '@endora-commerce/contracts';
import type { StorefrontSeoMeta, StorefrontSeoMetaEntityType } from '@endora-commerce/contracts';
import { apiGet, type RequestContext } from './client';
import type { ModulePresenceSet } from './module-presence';

/**
 * Issue #2688 — the SEO overrides in force for a category or a CMS page, for its page head
 * (`GET /api/v1/storefront/seo/meta/:entityType/:entityId`). Every non-`null` field is the value
 * the admin meta editor shows as resolved at that language; a `null` one leaves the page its own.
 *
 * `null` means "render the head the page derives itself", which is the answer in three cases:
 *
 * - `seo` is not in the presence projection — the page renders as it did before overrides reached
 *   it, and nothing is asked (Constitution XVII);
 * - the backend answers `MODULE_DISABLED`, for the length of one projection window;
 * - the read fails. A page head is an addition to a page that must still render: a category whose
 *   overrides could not be read still sells its products, as `getCategoryPageContent` answers for
 *   its content.
 *
 * Kept in the Data Cache under the entity's own tag, which `seo` drops when the overrides change
 * (`SEO_META_CHANGED_EVENT`); the window bounds staleness when that drop is lost. Anonymous and
 * shared: an override carries nothing about the viewer.
 */
export async function getSeoMetaOverrides(
  target: {
    entityType: StorefrontSeoMetaEntityType;
    entityId: string;
    /** The language the page is served in, when the page knows it (a CMS page); else the request's. */
    language?: string | undefined;
  },
  ctx: RequestContext,
  modules: Pick<ModulePresenceSet, 'isPresent'>,
): Promise<StorefrontSeoMeta | null> {
  if (!modules.isPresent('seo')) return null;
  const query = target.language ? `?${new URLSearchParams({ language: target.language }).toString()}` : '';
  try {
    const res = await apiGet<{ data: StorefrontSeoMeta }>(
      `/api/v1/storefront/seo/meta/${encodeURIComponent(target.entityType)}/${encodeURIComponent(target.entityId)}${query}`,
      ctx,
      { revalidate: 300, tags: [SEO_META_STOREFRONT_CACHE_TAGS.entity(target.entityType, target.entityId)] },
    );
    return res.data;
  } catch {
    // `MODULE_DISABLED` and any other failure: both answers are the page's own head (above).
    return null;
  }
}
