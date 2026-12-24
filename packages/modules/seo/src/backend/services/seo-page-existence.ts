import type { CatalogCategoryReadPort, CatalogProductReadPort, CmsPageReadPort, SeoEntityType } from '@endora-commerce/contracts';
import type { SeoPageExistenceLookup } from './seo-file-columns.js';

/**
 * The most ids one read names. A products file is checked in batches of up to 1 000 rows, and a
 * row's cells can name several pages, so both {@link seoPageExistenceLookup} (per port read) and
 * `checkSeoCells` (per lookup call) split their ids into chunks of this size: one `in (…)` list
 * never grows with the file.
 */
export const SEO_PAGE_LOOKUP_CHUNK = 1000;

/** The reads a page-existence lookup answers from, and the presence probe that gates each. */
export interface SeoPageExistenceSources {
  isPresent(moduleId: string): boolean;
  products: Pick<CatalogProductReadPort, 'findByIds'>;
  categories: Pick<CatalogCategoryReadPort, 'findByIds'>;
  pages: Pick<CmsPageReadPort, 'findByIds'>;
}

const OWNER: Record<SeoEntityType, string> = { product: 'catalog', category: 'catalog', cms_page: 'cms' };

/** Splits `ids` into chunks of at most {@link SEO_PAGE_LOOKUP_CHUNK}. */
export function seoLookupChunks(ids: readonly string[]): string[][] {
  const chunks: string[][] = [];
  for (let start = 0; start < ids.length; start += SEO_PAGE_LOOKUP_CHUNK) chunks.push(ids.slice(start, start + SEO_PAGE_LOOKUP_CHUNK));
  return chunks;
}

/**
 * Which of `ids` exist as live pages of `entityType`, read at most {@link SEO_PAGE_LOOKUP_CHUNK}
 * ids at a time. While the page type's owner module (`catalog` for products and categories, `cms`
 * for CMS pages) is off, none exists: its port would answer 503 and fail every row of the call,
 * whereas a page that cannot be served is, for a check, a page that does not exist — so only the
 * cells naming one are refused.
 */
export function seoPageExistenceLookup(sources: SeoPageExistenceSources): SeoPageExistenceLookup {
  return async (entityType, ids) => {
    const found = new Set<string>();
    if (ids.length === 0 || !sources.isPresent(OWNER[entityType])) return found;
    for (const chunk of seoLookupChunks(ids)) {
      const records =
        entityType === 'product'
          ? await sources.products.findByIds(chunk, { liveOnly: true })
          : entityType === 'category'
            ? await sources.categories.findByIds(chunk, { liveOnly: true })
            : await sources.pages.findByIds(chunk);
      for (const record of records) found.add(record.id);
    }
    return found;
  };
}
