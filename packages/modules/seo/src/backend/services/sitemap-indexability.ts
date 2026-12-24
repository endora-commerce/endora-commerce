import {
  sameLanguage,
  seoPageDirectivesChangedEventSchema,
  sitemapChannelUrlFacts,
  SEO_PAGE_DIRECTIVES_CHANGED_EVENT,
  type SeoEntityType,
  type SitemapChange,
  type SitemapEntry,
  type SitemapSource,
} from '@endora-commerce/contracts';
import type { PageDirectiveResolver } from './page-directive-resolver.service.js';
import type { SitemapIndexability } from './sitemap-pipeline.js';

/**
 * `specs/220-page-robots-canonical/contracts/sitemap-indexability.md` — step 4 of spec 217's sitemap
 * pipeline (its research R-6), and how a directive change reaches the sitemap.
 *
 * **The step** drops each language version a page's directives exclude — its own robots `noindex`, or
 * an active canonical override (`page-head-resolution.md` §2) — so the sitemap neither lists it nor
 * names it as an alternate (FR-020). Which versions are excluded is the resolver's answer, the one the
 * storefront read and the admin status give: there is no second copy of the rule here. A source with
 * no `seoEntityType` is left as it is; the type comes from the registered source, never from a list.
 *
 * **Freshness** (FR-021): a directive change marks, at every present source of each target's type,
 * the targets' ids — the marks a contributor's own change makes (spec 217 research R-4). A target's
 * own change of address or availability is reported by its owner for that target only; the pages
 * naming it follow at their part's next render or at the 6-hour reconcile.
 */

export function createSitemapIndexability(resolver: Pick<PageDirectiveResolver, 'excludedVersions'>): SitemapIndexability {
  return async ({ channel, seoEntityType, entities }) => {
    const unlisted = new Set<SitemapEntry>();
    if (seoEntityType === undefined || entities.length === 0) return unlisted;
    const excluded = await resolver.excludedVersions(
      seoEntityType,
      entities.map((entity) => entity.entityId),
      { id: channel.id, code: channel.code, ...sitemapChannelUrlFacts(channel) },
    );
    if (excluded.size === 0) return unlisted;
    for (const entity of entities) {
      const languages = excluded.get(entity.entityId);
      if (languages === undefined) continue;
      for (const entry of entity.entries) {
        if (languages.some((language) => sameLanguage(language, entry.languageCode))) unlisted.add(entry);
      }
    }
    return unlisted;
  };
}

export interface SitemapDirectivesChangedDeps {
  /** The sources whose contributor is present now (`seoSitemapSourceRegistry.present()`). */
  readonly sources: () => ReadonlyArray<Pick<SitemapSource, 'type' | 'seoEntityType'>>;
  /** What every source's `notify` reaches (`seoSitemapNotify`): collects, never throws, never waits. */
  readonly notify: (type: string, change: SitemapChange) => void;
}

/**
 * The sitemap's subscriber of {@link SEO_PAGE_DIRECTIVES_CHANGED_EVENT}: one mark per source for every
 * target of its type in the event, so a thousand pages are one write of their ids, never one build each.
 */
export function sitemapDirectivesChangedHandler(deps: SitemapDirectivesChangedDeps): (payload: unknown) => Promise<void> {
  return async (payload) => {
    const parsed = seoPageDirectivesChangedEventSchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(`[seo] ${SEO_PAGE_DIRECTIVES_CHANGED_EVENT} did not parse; nothing marked for the sitemap: ${parsed.error.message}`);
    }
    const idsByType = new Map<SeoEntityType, string[]>();
    for (const target of parsed.data.targets) {
      const ids = idsByType.get(target.entityType) ?? [];
      ids.push(target.entityId);
      idsByType.set(target.entityType, ids);
    }
    for (const source of deps.sources()) {
      const entityIds = source.seoEntityType === undefined ? undefined : idsByType.get(source.seoEntityType);
      if (entityIds !== undefined) deps.notify(source.type, { salesChannelIds: parsed.data.salesChannelIds, entityIds });
    }
  };
}
