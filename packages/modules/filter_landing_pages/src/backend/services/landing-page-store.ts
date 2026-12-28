import type { EntityManager } from '@mikro-orm/postgresql';
import type { CanonicalLandingFilter } from '@endora-commerce/contracts';
import { FilterLandingPageLanguage } from '../entities/filter-landing-page-language.entity.js';
import type { LandingAddressPage, LandingAddressStore } from './address-source.js';
import type { LandingIndexSource, StoredLandingPage, StoredLandingVersion } from './landing-page-index.js';
import type { LandingPageHolder, LandingPageStore } from './landing-page-writer.js';
import type { LandingSitemapReads } from './sitemap-source.js';

/**
 * The writer's persisted checks over the module's own tables (`specs/218-filter-landing-pages/`
 * data-model.md §1 – §2). Each reads committed rows; the unique indexes hold the same rules for a
 * concurrent save, answered by the Commands at flush.
 */
export function createLandingPageStore(emFactory: () => EntityManager): LandingPageStore {
  const execute = <T>(sql: string, params: unknown[]): Promise<T[]> => emFactory().getConnection().execute<T[]>(sql, params);

  return {
    async holderOfCode(channelId, code, exceptId) {
      const rows = await execute<LandingPageHolder>(
        `select "id", "code" from "filter_landing_pages"
          where "sales_channel_id" = ? and "code" = ? and (?::uuid is null or "id" <> ?::uuid) limit 1`,
        [channelId, code, exceptId, exceptId],
      );
      return rows[0] ?? null;
    },

    async holderOfSignature(channelId, categoryId, signature, exceptId) {
      const rows = await execute<LandingPageHolder>(
        `select "id", "code" from "filter_landing_pages"
          where "sales_channel_id" = ? and "category_id" = ? and "filter_signature" = ? and (?::uuid is null or "id" <> ?::uuid) limit 1`,
        [channelId, categoryId, signature, exceptId, exceptId],
      );
      return rows[0] ?? null;
    },

    async holdersOfSlugs(channelId, categoryId, slugs, exceptId) {
      if (slugs.length === 0) return [];
      const rows = await execute<{ id: string; code: string; language_code: string; slug: string }>(
        `select p."id", p."code", l."language_code", l."slug"
           from "filter_landing_page_languages" l
           join "filter_landing_pages" p on p."id" = l."filter_landing_page_id"
          where l."sales_channel_id" = ? and l."category_id" = ?
            and (lower(l."language_code"), l."slug") in (select lower(x."language_code"), x."slug"
                                                           from jsonb_to_recordset(?::jsonb) as x("language_code" text, "slug" text))
            and (?::uuid is null or p."id" <> ?::uuid)`,
        [channelId, categoryId, JSON.stringify(slugs.map((s) => ({ language_code: s.languageCode, slug: s.slug }))), exceptId, exceptId],
      );
      return rows.map((row) => ({ id: row.id, code: row.code, languageCode: row.language_code, slug: row.slug }));
    },

    async countInChannel(channelId) {
      const rows = await execute<{ n: string }>(`select count(*)::text as "n" from "filter_landing_pages" where "sales_channel_id" = ?`, [channelId]);
      return Number(rows[0]?.n ?? 0);
    },

    async storedDocuments(pageId) {
      const versions = await emFactory().find(FilterLandingPageLanguage, { filterLandingPageId: pageId }, { populate: ['introContent', 'footerContent'] });
      return versions.flatMap((version) => [version.introContent, version.footerContent]).filter((document) => document !== null && document !== undefined);
    },
  };
}

/**
 * The index's reads over the module's own tables (`landing-page-index.ts`): a channel's pages with
 * their versions, without the Page Builder documents, and one version's documents on a resolve hit —
 * and the sitemap source's page of active ones, in id order (`sitemap-source.ts`).
 */
export function createLandingPageReadStore(emFactory: () => EntityManager): Pick<LandingIndexSource, 'pages' | 'content'> & Pick<LandingSitemapReads, 'activePages'> {
  const execute = <T>(sql: string, params: unknown[]): Promise<T[]> => emFactory().getConnection().execute<T[]>(sql, params);

  const read = async (channelId: string, where: string, params: unknown[]): Promise<StoredLandingPage[]> => {
    const rows = await execute<{
      id: string;
      category_id: string;
      filters: CanonicalLandingFilter[] | string;
      filter_signature: string;
      is_active: boolean;
      position: number;
      versions: StoredLandingVersion[] | string;
    }>(
      `select p."id", p."category_id", p."filters", p."filter_signature", p."is_active", p."position",
              coalesce((select json_agg(json_build_object('id', l."id", 'languageCode', l."language_code", 'slug', l."slug",
                                                          'title', l."title", 'metaDescription', l."meta_description", 'heading', l."heading",
                                                          'contentChangedAt', l."content_changed_at")
                                        order by l."language_code")
                          from "filter_landing_page_languages" l where l."filter_landing_page_id" = p."id"), '[]'::json) as "versions"
         from "filter_landing_pages" p
        where p."sales_channel_id" = ? ${where}`,
      [channelId, ...params],
    );
    const json = <T>(value: T | string): T => (typeof value === 'string' ? (JSON.parse(value) as T) : value);
    return rows.map((row) => ({
      id: row.id,
      categoryId: row.category_id,
      filters: json(row.filters),
      signature: row.filter_signature,
      isActive: row.is_active,
      position: row.position,
      versions: json(row.versions),
    }));
  };

  return {
    pages: (channelId) => read(channelId, 'order by p."id"', []),

    activePages: (channelId, { after, before }, limit) =>
      read(
        channelId,
        'and p."is_active" and (?::uuid is null or p."id" > ?::uuid) and (?::uuid is null or p."id" < ?::uuid) order by p."id" limit ?',
        [after, after, before, before, limit],
      ),

    async content(versionId) {
      // The documents are lazy columns: this is the one read that asks for them.
      const version = await emFactory().findOne(FilterLandingPageLanguage, { id: versionId }, { populate: ['introContent', 'footerContent'] });
      return version === null ? null : { introContent: version.introContent ?? null, footerContent: version.footerContent ?? null };
    },
  };
}

/** Whether the module holds any landing page, on any channel. */
export async function anyLandingPage(emFactory: () => EntityManager): Promise<boolean> {
  const rows = await emFactory().getConnection().execute<unknown[]>(`select 1 from "filter_landing_pages" limit 1`);
  return rows.length > 0;
}

/** The landing pages of the categories, every channel, in id order — what a category event names. */
export async function landingPagesOfCategories(
  emFactory: () => EntityManager,
  categoryIds: readonly string[],
): Promise<Array<{ id: string; salesChannelId: string; categoryId: string }>> {
  if (categoryIds.length === 0) return [];
  const rows = await emFactory()
    .getConnection()
    .execute<Array<{ id: string; sales_channel_id: string; category_id: string }>>(
      `select "id", "sales_channel_id", "category_id" from "filter_landing_pages"
        where "category_id" in (select x::uuid from jsonb_array_elements_text(?::jsonb) as t(x))
        order by "id"`,
      [JSON.stringify(categoryIds)],
    );
  return rows.map((row) => ({ id: row.id, salesChannelId: row.sales_channel_id, categoryId: row.category_id }));
}

/** A row of {@link selectLandingPages}: a page with its versions, without the Page Builder documents. */
interface LandingPageRow {
  id: string;
  sales_channel_id: string;
  code: string;
  category_id: string;
  filters: CanonicalLandingFilter[] | string;
  filter_signature: string;
  is_active: boolean;
  position: number;
  versions: StoredLandingVersion[] | string;
}

/** Pages with their versions, `where` a condition on `p`, in id order (`limit` when given). */
async function selectLandingPages(emFactory: () => EntityManager, where: string, params: unknown[], limit?: number): Promise<LandingAddressPage[]> {
  const rows = await emFactory()
    .getConnection()
    .execute<LandingPageRow[]>(
      `select p."id", p."sales_channel_id", p."code", p."category_id", p."filters", p."filter_signature", p."is_active", p."position",
              coalesce((select json_agg(json_build_object('id', l."id", 'languageCode', l."language_code", 'slug', l."slug",
                                                          'title', l."title", 'metaDescription', l."meta_description", 'heading', l."heading")
                                        order by l."language_code")
                          from "filter_landing_page_languages" l where l."filter_landing_page_id" = p."id"), '[]'::json) as "versions"
         from "filter_landing_pages" p
        where ${where}
        order by p."id"${limit === undefined ? '' : ' limit ?'}`,
      limit === undefined ? params : [...params, limit],
    );
  const json = <T>(value: T | string): T => (typeof value === 'string' ? (JSON.parse(value) as T) : value);
  return rows.map((row) => ({
    id: row.id,
    salesChannelId: row.sales_channel_id,
    code: row.code,
    categoryId: row.category_id,
    filters: json(row.filters),
    signature: row.filter_signature,
    isActive: row.is_active,
    position: row.position,
    versions: json(row.versions),
  }));
}

/** The ids as a jsonb array parameter, compared as uuids. */
const ID_LIST = `(select x::uuid from jsonb_array_elements_text(?::jsonb) as t(x))`;

/**
 * The URL redirects address source's reads over the module's own tables (`address-source.ts`,
 * research R-9). Ids are checked against the uuid grammar first, so a malformed one is no page
 * rather than a database error.
 */
export function createLandingAddressStore(emFactory: () => EntityManager): LandingAddressStore {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const uuids = (ids: readonly string[]): string[] => [...new Set(ids.filter((id) => UUID.test(id)))];

  return {
    async pagesByIds(ids) {
      const wanted = uuids(ids);
      return wanted.length === 0 ? [] : selectLandingPages(emFactory, `p."id" in ${ID_LIST}`, [JSON.stringify(wanted)]);
    },

    async pagesOfChannel(channelId, after, limit) {
      // The cursor condition is written only when there is a cursor: a plain `id > ?` lets the
      // planner read the primary key as a range, where `? is null or id > ?` could not.
      return after === null
        ? selectLandingPages(emFactory, `p."sales_channel_id" = ?`, [channelId], limit)
        : selectLandingPages(emFactory, `p."sales_channel_id" = ? and p."id" > ?::uuid`, [channelId, after], limit);
    },

    async pagesWithSlugs(channelId, slugs) {
      if (slugs.length === 0) return [];
      return selectLandingPages(
        emFactory,
        `p."sales_channel_id" = ? and exists (select 1 from "filter_landing_page_languages" l
                                               where l."filter_landing_page_id" = p."id"
                                                 and l."slug" in (select jsonb_array_elements_text(?::jsonb)))`,
        [channelId, JSON.stringify([...new Set(slugs)])],
      );
    },

    async pagesByCodes(keys) {
      if (keys.length === 0) return [];
      return selectLandingPages(
        emFactory,
        `(p."sales_channel_id", p."code") in (select x."sales_channel_id"::uuid, x."code"
                                                from jsonb_to_recordset(?::jsonb) as x("sales_channel_id" text, "code" text))`,
        [JSON.stringify(keys.map((key) => ({ sales_channel_id: key.salesChannelId, code: key.code })))],
      );
    },

    async existing(ids) {
      const wanted = uuids(ids);
      if (wanted.length === 0) return new Set();
      const rows = await emFactory()
        .getConnection()
        .execute<Array<{ id: string }>>(`select "id" from "filter_landing_pages" where "id" in ${ID_LIST}`, [JSON.stringify(wanted)]);
      return new Set(rows.map((row) => row.id));
    },
  };
}
