import {
  SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS,
  storefrontPageDirectivesResponseSchema,
  type PageHeadDirectives,
  type SeoEntityType,
} from '@endora-commerce/contracts';
import { apiGet, withoutViewer, type RequestContext } from './client';
import type { ModulePresenceSet } from './module-presence';

/**
 * `specs/220-page-robots-canonical/` — a page's own robots directive, its active canonical override
 * and its excluded language versions on the request's channel, for its head
 * (`GET /api/v1/storefront/seo/directives/:entityType/:entityId`, `contracts/directives-api.md` §4).
 * The answer is `resolvePageHead`'s `directives` input as it is.
 *
 * `null` means "no page-level directives: render today's head" (FR-031), which is the answer when:
 *
 * - `seo` is not in the presence projection — nothing is asked (Constitution XVII);
 * - the backend answers `MODULE_DISABLED`, for the length of one projection window;
 * - the backend answers `404`: an older backend that has no such route, or a page the channel does
 *   not serve in that language;
 * - the channel is closed to anonymous visitors (`SALES_CHANNEL_SIGN_IN_REQUIRED`): its pages are
 *   not public, so no crawler reads their heads either;
 * - the read fails, or answers a shape this storefront does not know. A head is an addition to a
 *   page that must still render.
 *
 * **Anonymous, always.** The answer is kept 300 s in the shared Data Cache under the page's tag,
 * which `seo` drops when a directive of the page or of its target changes; an entry stored there is
 * served to every visitor and to the crawler, so it must never be one a buyer's session produced.
 * The buyer's credential is dropped here rather than trusted to the caller, and a closed store's
 * refusal is not repeated as the buyer.
 */
export async function getPageDirectives(
  target: {
    entityType: SeoEntityType;
    entityId: string;
    /** The language the page is served in, when the page knows it (a CMS page); else the request's. */
    language?: string | undefined;
  },
  ctx: RequestContext,
  modules: Pick<ModulePresenceSet, 'isPresent'>,
): Promise<PageHeadDirectives | null> {
  if (!modules.isPresent('seo')) return null;
  const query = target.language ? `?${new URLSearchParams({ language: target.language }).toString()}` : '';
  try {
    const body = await apiGet<unknown>(
      `/api/v1/storefront/seo/directives/${encodeURIComponent(target.entityType)}/${encodeURIComponent(target.entityId)}${query}`,
      withoutViewer(ctx),
      { revalidate: 300, tags: [SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity(target.entityType, target.entityId)] },
    );
    const parsed = storefrontPageDirectivesResponseSchema.safeParse(body);
    if (!parsed.success) return null;
    const { robots, canonicalPath, excludedLanguages, defaultLanguage } = parsed.data.data;
    return { robots, canonicalPath, excludedLanguages, defaultLanguage };
  } catch {
    // Every refusal and failure above: the page's own head.
    return null;
  }
}
