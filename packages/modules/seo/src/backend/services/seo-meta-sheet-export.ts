import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogCategoryReadPort, CmsPageReadPort, SeoMetaExportRow } from '@endora-commerce/contracts';
import { SEO_META_OVERRIDE_ADDRESS_KEYS, seoMetaOverrideAuditState } from '../commands/seo-meta-override.commands.js';
import { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';

/** Pages whose overrides one query reads. */
const PAGE_CHUNK = 500;

export interface SeoMetaSheetExportDeps {
  readonly emFactory: () => EntityManager;
  readonly categories: Pick<CatalogCategoryReadPort, 'findByIds'>;
  readonly pages: Pick<CmsPageReadPort, 'findByIds'>;
}

type SheetPage = Pick<SeoMetaExportRow, 'entityType' | 'id' | 'key'>;
/** Where the previous page of the export ended: the order's own columns. */
type Position = readonly [entityType: string, key: string, id: string, language: string];

/**
 * Spec 216 (`specs/216-seo-metadata-import-export/contracts/seo-meta-sheet.md` §8) — the rows of the
 * SEO metadata sheet's export: **every** stored override of a category that is not deleted, active
 * or not, and of an existing CMS page, one that holds nothing included, its values as stored.
 * Ordered by page type, key and language, and paged by an opaque cursor.
 *
 * The key is another module's, so the order is made here: each call reads which pages have an
 * override and their keys, then the overrides of only the pages it answers.
 */
export async function exportSeoMetaSheetRows(
  deps: SeoMetaSheetExportDeps,
  cursor: string | null,
  limit: number,
): Promise<{ rows: SeoMetaExportRow[]; next: string | null }> {
  const after = cursor === null ? null : (JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Position);
  const em = deps.emFactory();
  const pages = (await sheetPages(em, deps)).filter((page) => after === null || comparePositions(pagePosition(page), after.slice(0, 3)) >= 0);

  const rows: SeoMetaExportRow[] = [];
  for (let start = 0; start < pages.length && rows.length <= limit; start += PAGE_CHUNK) {
    const chunk = pages.slice(start, start + PAGE_CHUNK);
    const overrides = await overridesByPage(em, chunk);
    for (const page of chunk) {
      for (const row of overrides.get(`${page.entityType}\n${page.id}`) ?? []) {
        if (after !== null && comparePositions([...pagePosition(page), row.locale!], after) <= 0) continue;
        rows.push({ ...page, language: row.locale!, values: valuesOf(row) });
      }
    }
  }
  const answered = rows.slice(0, limit);
  const last = answered.at(-1);
  const next =
    rows.length > limit && last !== undefined
      ? Buffer.from(JSON.stringify([...pagePosition(last), last.language] satisfies Position), 'utf8').toString('base64url')
      : null;
  return { rows: answered, next };
}

const pagePosition = (page: SheetPage) => [page.entityType, page.key, page.id] as const;

/** By code unit, so the order does not depend on the server's locale and a cursor compares as the sort did. */
function comparePositions(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]! < b[i]!) return -1;
    if (a[i]! > b[i]!) return 1;
  }
  return 0;
}

/** The existing pages with an override, in the export's order. */
async function sheetPages(em: EntityManager, deps: SeoMetaSheetExportDeps): Promise<SheetPage[]> {
  const pages: SheetPage[] = [];
  for (const entityType of ['category', 'cms_page'] as const) {
    const ids = (
      await em.execute<Array<{ entity_id: string }>>(
        `select distinct entity_id from seo_meta_overrides where entity_type = ? and sales_channel_id is null and locale is not null`,
        [entityType],
      )
    ).map((row) => row.entity_id);
    for (let start = 0; start < ids.length; start += 1_000) {
      const chunk = ids.slice(start, start + 1_000);
      const found = entityType === 'category' ? await deps.categories.findByIds(chunk, { liveOnly: true }) : await deps.pages.findByIds(chunk);
      for (const page of found) pages.push({ entityType, id: page.id, key: page.slug });
    }
  }
  return pages.sort((a, b) => comparePositions(pagePosition(a), pagePosition(b)));
}

async function overridesByPage(em: EntityManager, pages: readonly SheetPage[]): Promise<Map<string, SeoMetaOverride[]>> {
  const rows = await em.find(SeoMetaOverride, { entityId: { $in: pages.map((page) => page.id) }, salesChannelId: null, locale: { $ne: null } });
  const out = new Map<string, SeoMetaOverride[]>();
  for (const row of rows.sort((a, b) => comparePositions([a.locale!], [b.locale!]))) {
    const key = `${row.entityType}\n${row.entityId}`;
    out.set(key, [...(out.get(key) ?? []), row]);
  }
  return out;
}

/** Every value of the row's projection, keyed by its field, as stored. */
function valuesOf(row: SeoMetaOverride): Record<string, string | null> {
  const address: readonly string[] = SEO_META_OVERRIDE_ADDRESS_KEYS;
  return Object.fromEntries(
    Object.entries(seoMetaOverrideAuditState(row))
      .filter(([key]) => !address.includes(key))
      .map(([key, value]) => [key, typeof value === 'string' ? value : null]),
  );
}
