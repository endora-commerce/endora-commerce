import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ANONYMOUS_PRODUCT_AUDIENCE,
  addressClassKey,
  createSitemapChangeRelay,
  isInsideWindow,
  isProductVisibleTo,
  latestModified,
  productDefaultPath,
  productPath,
  sameLanguage,
  sitemapChannelUrlFacts,
  storefrontPagePath,
  type AssetReadPort,
  type AddressClass,
  type AssetRecord,
  type SitemapChange,
  type SitemapEntity,
  type SitemapSource,
  type SitemapSourceChannel,
} from '@endora-commerce/contracts';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { categoriesShownInChannel } from './category-channel-scope.js';
import { categoriesAtPaths, listCategoryStorefrontPaths } from './category-storefront-paths.js';
import { resolvePrimaryAssets, SOCIAL_PREVIEW_ROLES } from './primary-asset-url.js';
import type { ProductAvailabilityService } from './product-availability.service.js';
import { uuidArrayLiteral } from './sql-id-arrays.js';
import { productsAtPaths } from './url-address-sources.js';
import { effectiveKeyAt, type KeyRowLike } from './url-key.service.js';

/**
 * Catalog's two sitemap sources, `products` and `categories`
 * (`specs/217-sitemap-index/contracts/sitemap-sources.md` §2).
 *
 * Each lists what an anonymous visitor may open on the channel now, at the address the page itself
 * declares, dated by the rows that page is made of. No crawler policy is applied here: redirects,
 * the channel gate, indexability and duplicates are `seo`'s, for every source alike.
 */

export interface CatalogSitemapSource extends SitemapSource {
  /** Report a change of these pages; reaches nobody while `seo` is not composed. */
  notify(change: SitemapChange): void;
}

export interface ProductsSitemapSourceDeps {
  readonly emFactory: () => EntityManager;
  readonly membership: Pick<SalesChannelMembershipPort, 'entityIdsInChannelSubquery'>;
  readonly availability: Pick<ProductAvailabilityService, 'describeChannelAvailability'>;
  readonly assets: AssetReadPort;
  readonly now?: () => Date;
}

interface KeyRow extends KeyRowLike {
  readonly updatedAt: Date | string;
}

/** The key row whose key is effective at the language, or `undefined` when the entity's own slug is. */
function effectiveKeyRow(rows: readonly KeyRow[], languageCode: string): KeyRow | undefined {
  return (
    rows.find((row) => row.languageCode !== null && sameLanguage(row.languageCode, languageCode)) ??
    rows.find((row) => row.languageCode === null)
  );
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(key(row));
    if (list === undefined) out.set(key(row), [row]);
    else list.push(row);
  }
  return out;
}

async function keyRows(
  em: EntityManager,
  table: { readonly name: 'product_url_keys' | 'category_url_keys'; readonly idColumn: 'product_id' | 'category_id' },
  ids: readonly string[],
  channelId: string,
): Promise<Map<string, KeyRow[]>> {
  const rows = await em.execute<Array<{ entity_id: string; language_code: string | null; key: string; updated_at: Date | string }>>(
    `select "${table.idColumn}"::text as entity_id, language_code, key, updated_at from "${table.name}"
      where sales_channel_id = ? and "${table.idColumn}" = any(?::uuid[])`,
    [channelId, uuidArrayLiteral(ids)],
  );
  return groupBy(
    rows.map((row) => ({
      entityId: row.entity_id,
      salesChannelId: channelId,
      languageCode: row.language_code,
      key: row.key,
      updatedAt: row.updated_at,
    })),
    (row) => row.entityId,
  );
}

/** The image's address when anybody may fetch it: a live, public asset with an absolute URL. */
function publicImageUrl(asset: AssetRecord | null | undefined): string | null {
  if (asset == null || asset.visibility !== 'public' || asset.deletedAt !== null) return null;
  return /^https?:\/\//i.test(asset.storageUrl) ? asset.storageUrl : null;
}

/** The channel's id and URL languages, as the address lookups read them. */
function urlLanguagesOf(channel: SitemapSourceChannel): { id: string; languages: string[] } {
  return { id: channel.id, languages: channel.languages.map((language) => language.languageCode) };
}

export function createProductsSitemapSource(deps: ProductsSitemapSourceDeps): CatalogSitemapSource {
  const now = deps.now ?? (() => new Date());
  return {
    ...createSitemapChangeRelay(),
    type: 'products',
    seoEntityType: 'product',
    contributorModuleId: 'catalog',

    // Feature 220 (ruling OQ-1): the lookup `classifyPaths` of the `product` address source runs.
    entitiesAtPaths: (channel, items) => productsAtPaths(deps.emFactory(), urlLanguagesOf(channel), items),

    async list(channel, range, limit) {
      const em = deps.emFactory();
      const inChannel = deps.membership.entityIdsInChannelSubquery(channel.id, 'product');
      // The channel's live products by id; who may open them is `describeChannelAvailability`'s answer.
      const candidates = await em.execute<Array<{ id: string; slug: string; updated_at: Date | string }>>(
        `select p.id::text as id, p.slug, p.updated_at from products p
          where p.deleted_at is null and p.archived_at is null and p.id in (${inChannel.sql})
            and (?::uuid is null or p.id > ?::uuid) and (?::uuid is null or p.id < ?::uuid)
          order by p.id asc limit ?`,
        [...inChannel.params, range.after, range.after, range.before, range.before, limit],
      );
      const next = candidates.length < limit ? null : candidates[candidates.length - 1]!.id;
      const described = await deps.availability.describeChannelAvailability(candidates.map((row) => row.id), channel.id);
      const at = now();
      const open = candidates.filter((row) => {
        const d = described.get(row.id);
        return (
          d !== undefined &&
          d.liveLanguages.length > 0 &&
          isInsideWindow(d.window, at) &&
          isProductVisibleTo(d.audience, ANONYMOUS_PRODUCT_AUDIENCE)
        );
      });
      if (open.length === 0) return { entities: [], next };

      const ids = open.map((row) => row.id);
      const keys = await keyRows(em, { name: 'product_url_keys', idColumn: 'product_id' }, ids, channel.id);
      const channelRows = await em.execute<Array<{ product_id: string; updated_at: Date | string }>>(
        `select product_id::text as product_id, updated_at from product_channel_scopes
          where sales_channel_id = ? and product_id = any(?::uuid[])`,
        [channel.id, uuidArrayLiteral(ids)],
      );
      const channelTimes = new Map(channelRows.map((row) => [row.product_id, row.updated_at]));
      const languageTimes = groupBy(
        await em.execute<Array<{ product_id: string; language_code: string; updated_at: Date | string }>>(
          `select product_id::text as product_id, language_code, updated_at from product_channel_language_scopes
            where sales_channel_id = ? and product_id = any(?::uuid[])`,
          [channel.id, uuidArrayLiteral(ids)],
        ),
        (row) => row.product_id,
      );
      // The image the page's own social preview shows, which may differ per language.
      const images = new Map<string, Map<string, AssetRecord | null>>();
      for (const { languageCode } of channel.languages) {
        images.set(languageCode, await resolvePrimaryAssets(em, deps.assets, ids, channel.id, languageCode, SOCIAL_PREVIEW_ROLES));
      }

      const facts = sitemapChannelUrlFacts(channel);
      const entities = open.map((row): SitemapEntity => {
        const own = keys.get(row.id) ?? [];
        const live = described.get(row.id)!.liveLanguages;
        return {
          key: row.id,
          entityId: row.id,
          entries: channel.languages
            .filter(({ languageCode }) => live.some((code) => sameLanguage(code, languageCode)))
            .map(({ languageCode }) => {
              const keyRow = effectiveKeyRow(own, languageCode);
              const key = keyRow?.key ?? row.slug;
              const image = publicImageUrl(images.get(languageCode)?.get(row.id));
              return {
                languageCode,
                path: productPath({ key, languageCode, channel: facts }),
                logicalPath: productDefaultPath(key),
                lastModified: latestModified(
                  row.updated_at,
                  channelTimes.get(row.id),
                  languageTimes.get(row.id)?.find((scope) => sameLanguage(scope.language_code, languageCode))?.updated_at,
                  keyRow?.updatedAt,
                ),
                ...(image === null ? {} : { images: [image] }),
              };
            }),
          // Not live in the default language: that address answers 404, so nothing points at it.
          xDefaultPath: live.some((code) => sameLanguage(code, channel.defaultLanguage))
            ? productDefaultPath(effectiveKeyAt(own, row.slug, channel.id, channel.defaultLanguage))
            : null,
        };
      });
      return { entities, next };
    },
  };
}

export interface CategoriesSitemapSourceDeps {
  readonly emFactory: () => EntityManager;
  readonly membership: Pick<SalesChannelMembershipPort, 'entityIdsInChannelSubquery'>;
}

export function createCategoriesSitemapSource(deps: CategoriesSitemapSourceDeps): CatalogSitemapSource {
  return {
    ...createSitemapChangeRelay(),
    type: 'categories',
    seoEntityType: 'category',
    contributorModuleId: 'catalog',

    // Feature 220 (ruling OQ-1): spec 214's `classifyCategoryPaths` lookup, with the holder. An address
    // of a category the channel does not show answers 404, so nothing holds it (issue #2680).
    async entitiesAtPaths(channel, items) {
      const out = new Map<string, { entityId: string; class: AddressClass }>();
      const scope = categoriesShownInChannel(deps.membership, channel.id);
      for (const [index, entityId] of await categoriesAtPaths(deps.emFactory(), urlLanguagesOf(channel), items, { scope })) {
        const item = items[index]!;
        out.set(addressClassKey(item.languageCode, item.logicalPath), { entityId, class: 'live' });
      }
      return out;
    },

    async list(channel, range, limit) {
      const em = deps.emFactory();
      const facts = sitemapChannelUrlFacts(channel);
      const { items, next } = await listCategoryStorefrontPaths(em, { id: channel.id, ...facts }, range.after, limit, {
        before: range.before,
        scope: categoriesShownInChannel(deps.membership, channel.id),
      });
      if (items.length === 0) return { entities: [], next };
      const ids = items.map((item) => item.categoryId);
      const times = new Map(
        (
          await em.execute<Array<{ id: string; updated_at: Date | string }>>(
            `select id::text as id, updated_at from categories where id = any(?::uuid[])`,
            [uuidArrayLiteral(ids)],
          )
        ).map((row) => [row.id, row.updated_at]),
      );
      // A key write does not touch the category row, so the effective key's own time counts too.
      const keys = await keyRows(em, { name: 'category_url_keys', idColumn: 'category_id' }, ids, channel.id);
      const entities = items.map((item): SitemapEntity => {
        const own = keys.get(item.categoryId) ?? [];
        return {
          key: item.categoryId,
          entityId: item.categoryId,
          entries: channel.languages.flatMap(({ languageCode }) => {
            const logicalPath = item.paths.get(languageCode);
            if (logicalPath === undefined) return [];
            return [
              {
                languageCode,
                path: storefrontPagePath({ path: logicalPath, languageCode, channel: facts }),
                logicalPath,
                lastModified: latestModified(times.get(item.categoryId), effectiveKeyRow(own, languageCode)?.updatedAt),
              },
            ];
          }),
          xDefaultPath: item.paths.get(channel.defaultLanguage) ?? null,
        };
      });
      return { entities, next };
    },
  };
}
