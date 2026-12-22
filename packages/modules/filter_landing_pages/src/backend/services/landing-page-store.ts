import type { EntityManager } from '@mikro-orm/postgresql';
import type { LandingPageHolder, LandingPageStore } from './landing-page-writer.js';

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
  };
}
