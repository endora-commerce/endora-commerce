import type { EntityManager } from '@mikro-orm/postgresql';
import type { CanonicalLandingFilter } from '@endora-commerce/contracts';
import type { LandingImportStore, StoredImportPage, StoredImportVersion } from './landing-page-import-plan.js';

/**
 * The import's and the export's reads over the module's own tables. A Page Builder document is
 * never read here: the file does not carry one (`contracts/csv-format.md` §1).
 */

/** How many keys one query is asked about. */
export const IMPORT_BATCH = 1_000;

export function inBatches<T>(items: readonly T[], size = IMPORT_BATCH): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += size) out.push(items.slice(start, start + size));
  return out;
}

/** With `lock`, the pages the file names stay locked until the transaction ends, in id order. */
export function createLandingImportStore(em: EntityManager, options: { readonly lock: boolean }): LandingImportStore {
  return {
    async pages(keys) {
      const out: StoredImportPage[] = [];
      for (const batch of inBatches(keys)) {
        const pages = await em.execute<
          Array<{ id: string; sales_channel_id: string; category_id: string; code: string; filters: CanonicalLandingFilter[]; filter_signature: string; is_active: boolean; position: number }>
        >(
          `select "id", "sales_channel_id", "category_id", "code", "filters", "filter_signature", "is_active", "position"
             from "filter_landing_pages"
            where ("sales_channel_id", "code") in (select x."channel", x."code" from jsonb_to_recordset(?::jsonb) as x("channel" uuid, "code" text))
            order by "id" ${options.lock ? 'for update' : ''}`,
          [JSON.stringify(batch.map(({ channelId, code }) => ({ channel: channelId, code })))],
        );
        if (pages.length === 0) continue;
        const versions = new Map<string, StoredImportVersion[]>();
        const rows = await em.execute<
          Array<{ id: string; page_id: string; language_code: string; slug: string; title: string; meta_description: string | null; heading: string }>
        >(
          `select "id", "filter_landing_page_id" as "page_id", "language_code", "slug", "title", "meta_description", "heading"
             from "filter_landing_page_languages"
            where "filter_landing_page_id" in (select x::uuid from jsonb_array_elements_text(?::jsonb) as t(x))`,
          [JSON.stringify(pages.map((page) => page.id))],
        );
        for (const row of rows) {
          const list = versions.get(row.page_id) ?? [];
          list.push({
            id: row.id,
            languageCode: row.language_code,
            slug: row.slug,
            title: row.title,
            metaDescription: row.meta_description ?? null,
            heading: row.heading,
          });
          versions.set(row.page_id, list);
        }
        for (const page of pages) {
          out.push({
            id: page.id,
            salesChannelId: page.sales_channel_id,
            categoryId: page.category_id,
            code: page.code,
            filters: page.filters,
            filterSignature: page.filter_signature,
            isActive: page.is_active,
            position: page.position,
            versions: versions.get(page.id) ?? [],
          });
        }
      }
      return out;
    },

    async holdersOfSlugs(addresses) {
      const out: Awaited<ReturnType<LandingImportStore['holdersOfSlugs']>> = [];
      for (const batch of inBatches(addresses)) {
        out.push(
          ...(await em.execute<Awaited<ReturnType<LandingImportStore['holdersOfSlugs']>>>(
            `select l."sales_channel_id" as "channelId", l."category_id" as "categoryId", l."language_code" as "languageCode", l."slug", p."id" as "pageId", p."code"
               from jsonb_to_recordset(?::jsonb) as x("channelId" uuid, "categoryId" uuid, "languageCode" text, "slug" text)
               join "filter_landing_page_languages" l
                 on l."sales_channel_id" = x."channelId" and l."category_id" = x."categoryId" and lower(l."language_code") = lower(x."languageCode") and l."slug" = x."slug"
               join "filter_landing_pages" p on p."id" = l."filter_landing_page_id"`,
            [JSON.stringify(batch)],
          )),
        );
      }
      return out;
    },

    async holdersOfSignatures(addresses) {
      const out: Awaited<ReturnType<LandingImportStore['holdersOfSignatures']>> = [];
      for (const batch of inBatches(addresses)) {
        out.push(
          ...(await em.execute<Awaited<ReturnType<LandingImportStore['holdersOfSignatures']>>>(
            `select p."sales_channel_id" as "channelId", p."category_id" as "categoryId", p."filter_signature" as "signature", p."id" as "pageId", p."code"
               from jsonb_to_recordset(?::jsonb) as x("channelId" uuid, "categoryId" uuid, "signature" text)
               join "filter_landing_pages" p
                 on p."sales_channel_id" = x."channelId" and p."category_id" = x."categoryId" and p."filter_signature" = x."signature"`,
            [JSON.stringify(batch)],
          )),
        );
      }
      return out;
    },

    async countInChannels(channelIds) {
      if (channelIds.length === 0) return new Map();
      const rows = await em.execute<Array<{ id: string; n: string }>>(
        `select "sales_channel_id" as "id", count(*)::text as "n" from "filter_landing_pages"
          where "sales_channel_id" in (select x::uuid from jsonb_array_elements_text(?::jsonb) as t(x)) group by 1`,
        [JSON.stringify(channelIds)],
      );
      return new Map(rows.map((row) => [row.id, Number(row.n)]));
    },
  };
}

export interface ExportedVersion {
  readonly code: string;
  readonly categoryId: string;
  readonly filterSignature: string;
  readonly isActive: boolean;
  readonly position: number;
  readonly languageCode: string;
  readonly slug: string;
  readonly title: string;
  readonly metaDescription: string | null;
  readonly heading: string;
}

/** One channel's versions by page code and language, after a position in that order. */
export async function readExportedVersions(
  em: EntityManager,
  channelId: string,
  filter: { readonly categoryId?: string | undefined; readonly isActive?: boolean | undefined },
  after: { readonly code: string; readonly language: string } | null,
  limit: number,
): Promise<ExportedVersion[]> {
  const where = [`p."sales_channel_id" = ?`];
  const params: unknown[] = [channelId];
  if (filter.categoryId !== undefined) {
    where.push(`p."category_id" = ?`);
    params.push(filter.categoryId);
  }
  if (filter.isActive !== undefined) {
    where.push(`p."is_active" = ?`);
    params.push(filter.isActive);
  }
  if (after !== null) {
    where.push(`(p."code" collate "C", lower(l."language_code") collate "C") > (?::text collate "C", ?::text collate "C")`);
    params.push(after.code, after.language.toLowerCase());
  }
  const rows = await em.execute<ExportedVersion[]>(
    `select p."code", p."category_id" as "categoryId", p."filter_signature" as "filterSignature", p."is_active" as "isActive", p."position",
            l."language_code" as "languageCode", l."slug", l."title", l."meta_description" as "metaDescription", l."heading"
       from "filter_landing_pages" p join "filter_landing_page_languages" l on l."filter_landing_page_id" = p."id"
      where ${where.join(' and ')}
      order by p."code" collate "C", lower(l."language_code") collate "C" limit ?`,
    [...params, limit],
  );
  return rows;
}
