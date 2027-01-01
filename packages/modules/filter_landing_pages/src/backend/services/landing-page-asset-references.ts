import type { EntityManager } from '@mikro-orm/postgresql';
import type { AssetReferenceHit, AssetReferenceRegistryPort } from '@endora-commerce/contracts';

/**
 * The library files landing pages embed, for `assets_library`'s reference registry: a file a stored
 * introduction or footer embeds cannot be deleted, and is an unrestricted reference (feature 166) —
 * a landing page is public. A reference is a string value under a key ending in `assetId`, in any
 * case: the rule the renderers read embeds by, and the one the writer's check reads.
 *
 * One statement for the batch: each document is walked once and its entries matched against the
 * asked ids. The jsonpath filter's `?` is written `\\?`, because `execute` reads a bare one as a
 * placeholder; the ids travel as one array literal of hex and dashes only.
 */
export function registerLandingPageAssetReferences(registry: AssetReferenceRegistryPort, emFactory: () => EntityManager): void {
  registry.register({
    ownerModuleId: 'filter_landing_pages',
    async findReferences(assetIds: string[]): Promise<AssetReferenceHit[]> {
      const ids = [...new Set(assetIds.map((id) => id.replace(/[^0-9a-fA-F-]/g, '')).filter((id) => id !== ''))];
      if (ids.length === 0) return [];
      const rows = (await emFactory().execute(
        `with asked as (select unnest(?::text[]) as aid)
         select distinct p."id"::text as "id", p."code", e.value as "asset_id"
           from "filter_landing_page_languages" l
           join "filter_landing_pages" p on p."id" = l."filter_landing_page_id"
           cross join lateral (values (l."intro_content"), (l."footer_content")) as d(document)
           cross join lateral jsonb_path_query(d.document, 'strict $.** \\? (@.type() == "object")') as o(node)
           cross join lateral jsonb_each_text(o.node) as e(key, value)
          where e.key ~* 'assetid$'
            and e.value in (select aid from asked)`,
        [`{${ids.map((id) => `"${id}"`).join(',')}}`],
      )) as Array<{ id: string; code: string; asset_id: string }>;
      return rows.map((row) => ({
        assetId: row.asset_id,
        kind: 'filter_landing_page_content',
        entityId: row.id,
        label: `Filter landing page "${row.code}"`,
        message: { key: 'assetReferences.page', params: { code: row.code } },
      }));
    },
  });
}
