import {
  createSitemapChangeRelay,
  filterLandingPagesChangedEventSchema,
  latestModified,
  sitemapChannelUrlFacts,
  type CatalogAttributeView,
  type SitemapChange,
  type SitemapEntity,
  type SitemapSource,
} from '@endora-commerce/contracts';
import { sameLanguage } from './landing-page-addresses.js';
import { servablePage, type ServablePage, type StoredLandingPage } from './landing-page-index.js';

/**
 * The `landing` source of every sales channel's sitemap (`specs/218-filter-landing-pages/`
 * contracts/sources-and-events.md §3, research R-8; `specs/217-sitemap-index/contracts/sitemap-sources.md`).
 *
 * It lists what the storefront serves, by the rule the storefront is answered with
 * ({@link servablePage}), less the versions that list no product (FR-023). No crawler policy is applied here: redirects,
 * the channel gate, indexability and duplicates are `seo`'s, for every source alike.
 *
 * The pages are read from the database and not from the landing index: a file is rendered again right
 * after a change, possibly in a process the change has not reached yet, and nothing would render it
 * a second time.
 */
export interface LandingSitemapReads {
  /** The channel's active pages with `after < id < before`, in id order. */
  activePages(channelId: string, range: { after: string | null; before: string | null }, limit: number): Promise<StoredLandingPage[]>;
  /** `catalogAttributeReadPort.listAll`. */
  attributes(): Promise<readonly CatalogAttributeView[]>;
  /** `catalogCategoryReadPort.reachableStorefrontPaths`: which categories the channel shows is `catalog`'s answer. */
  reachablePaths(categoryIds: readonly string[], channelId: string): Promise<ReadonlyMap<string, ReadonlyMap<string, string>>>;
  /** The emptiness record — `LandingPageIndex.nonEmpty`, which bounds its reads. */
  nonEmpty(channelId: string, page: ServablePage, languageCode: string): Promise<boolean>;
}

export interface LandingSitemapSource extends SitemapSource {
  /** Report a change of these pages; this module's own subscribers call it. */
  notify(change: SitemapChange): void;
}

export function createLandingSitemapSource(reads: LandingSitemapReads): LandingSitemapSource {
  return {
    ...createSitemapChangeRelay(),
    type: 'landing',
    contributorModuleId: 'filter_landing_pages',

    async list(channel, range, limit) {
      const scanned = await reads.activePages(channel.id, range, limit + 1);
      const pages = scanned.slice(0, limit);
      const next = scanned.length > limit ? pages[pages.length - 1]!.id : null;
      if (pages.length === 0) return { entities: [], next };
      const [attributes, paths] = await Promise.all([
        reads.attributes(),
        reads.reachablePaths([...new Set(pages.map((page) => page.categoryId))], channel.id),
      ]);
      const facts = sitemapChannelUrlFacts(channel);
      const entities = await Promise.all(
        pages.map(async (stored): Promise<SitemapEntity | null> => {
          const page = servablePage(stored, facts, attributes, paths);
          if (page === null) return null;
          const listed = await Promise.all(page.versions.map((version) => reads.nonEmpty(channel.id, page, version.languageCode)));
          const versions = page.versions.filter((_, index) => listed[index]);
          if (versions.length === 0) return null;
          return {
            key: page.id,
            entityId: page.id,
            entries: versions.map((version) => ({
              languageCode: version.languageCode,
              path: version.path,
              logicalPath: version.logicalPath,
              lastModified: latestModified(version.contentChangedAt),
            })),
            xDefaultPath: versions.find((version) => sameLanguage(version.languageCode, channel.defaultLanguage))?.logicalPath ?? null,
          };
        }),
      );
      return { entities: entities.filter((entity) => entity !== null), next };
    },
  };
}

/** `filter_landing_pages.changed.v1`, whatever its cause. An event it cannot read marks everything. */
export function reportLandingChange(source: Pick<LandingSitemapSource, 'notify'>, payload: unknown): void {
  const parsed = filterLandingPagesChangedEventSchema.safeParse(payload);
  source.notify(
    parsed.success
      ? { salesChannelIds: parsed.data.salesChannelIds, entityIds: parsed.data.landingPageIds }
      : { salesChannelIds: null, entityIds: null },
  );
}
