import type { EntityManager, FilterQuery } from '@mikro-orm/postgresql';
import type {
  CatalogCategoryAssignmentRecord,
  CatalogCategoryProductCount,
  CatalogCategoryReadPort,
  CatalogCategoryRecord,
  EntityExtensionReadOptions,
  WithEntityExtensions,
} from '@endora-commerce/contracts';
import {
  lazyEntityExtensionReads,
  type EntityExtensionReads,
  type SalesChannelMembershipPort,
  type SalesChannelResolutionPort,
} from '@endora-commerce/platform/kernel';
import { Category } from '../entities/category.entity.js';
import { categoriesShownInChannel, liveAssignedCategories } from './category-channel-scope.js';
import { CategoryUrlKeyService } from './category-url-key.service.js';
import { categoryStorefrontPaths } from './category-storefront-paths.js';

/** The host name side-table loaders register against (`specs/187-side-table-extensions/`). */
const HOST = 'catalog.Category';

type LookupOptions = { liveOnly?: boolean } & EntityExtensionReadOptions;
type Extended = WithEntityExtensions<CatalogCategoryRecord>;

/**
 * The category read model `catalog` publishes (feature 075, Phase P).
 *
 * Fourteen inbound sites read the `Category` entity: the inventory threshold
 * resolver, `price_lists` walking the ancestor chain, `product_feeds` mapping
 * the tree onto an external taxonomy, `seo` rendering a category page.
 *
 * `ancestorsOf` is the one method that is not a transcription of an existing
 * call. `price_lists` walks the parent pointer with a `findOne` per level —
 * a loop whose depth is data, in a module that does not own the table. Moving
 * it here bounds it: the write path forbids a cycle, but a corrupt
 * `parent_id` should degrade into a short answer rather than hang a request.
 *
 * `findById`, `findByIds`, `findBySlug`, `listAll` and `ancestorsOf` take
 * `options.include` (`specs/187-side-table-extensions/` FR-058): the
 * categories the lookup answered, after its own narrowing, are handed on the
 * entity manager that found them to the platform's `entityExtensionReads` —
 * the whole ancestor chain in one call, after the walk. Without `include`
 * nothing is resolved.
 */
const MAX_ANCESTOR_DEPTH = 64;

export class CatalogCategoryReadService implements CatalogCategoryReadPort {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** The kernel's `entityExtensionReads`; absent in a hand-built service, which has no loader to offer. */
    private readonly extensionReads: EntityExtensionReads = lazyEntityExtensionReads(() => undefined),
    /** The kernel's channel-membership accessor; absent in a hand-built service, which cannot answer {@link servedOnChannel}, {@link channelRestrictsCategories} or {@link reachableStorefrontPaths}. */
    private readonly membership?: Pick<SalesChannelMembershipPort, 'entityIdsInChannelSubquery'>,
    /**
     * The kernel's channel lookup: {@link servedOnChannel} and {@link reachableStorefrontPaths} take a channel id from their caller, and an
     * id that names no channel has no assignments, which the rule reads as "every category" (#2871).
     */
    private readonly channels?: Pick<SalesChannelResolutionPort, 'getById'>,
  ) {}

  async servedOnChannel(categoryIds: readonly string[], channelId: string): Promise<Set<string>> {
    const ids = [...new Set(categoryIds)];
    if (ids.length === 0) return new Set();
    if (this.membership === undefined || this.channels === undefined) {
      throw new Error('servedOnChannel needs the channel-membership accessor and the channel lookup');
    }
    // A channel id that names no channel shows nothing.
    if ((await this.channels.getById(channelId)) === null) return new Set();
    const shown = categoriesShownInChannel(this.membership, channelId);
    const rows = await this.emFactory().execute<Array<{ id: string }>>(
      `with recursive "reach" as (
         select c."id" from "categories" c
          where c."parent_category_id" is null and c."deleted_at" is null and c."is_active"
         union
         select c."id" from "categories" c join "reach" r on c."parent_category_id" = r."id"
          where c."deleted_at" is null and c."is_active"
       )
       select r."id"::text as "id" from "reach" r
        where r."id" = any(array[?]::uuid[]) and ${shown.sql('r')}`,
      [ids, ...shown.params],
    );
    return new Set(rows.map((row) => row.id));
  }

  /** Issue #2680 — whether the channel has a live category assignment; see the port's contract. */
  async channelRestrictsCategories(channelId: string): Promise<boolean> {
    if (this.membership === undefined) {
      throw new Error('channelRestrictsCategories needs the channel-membership accessor');
    }
    const live = liveAssignedCategories(this.membership, channelId);
    const rows = await this.emFactory().execute<Array<{ restricts: boolean }>>(
      `select exists (${live.sql}) as "restricts"`,
      live.params,
    );
    return rows[0]?.restricts === true;
  }

  async findById(id: string, options?: LookupOptions): Promise<Extended | null> {
    const em = this.emFactory();
    const category = await em.findOne(Category, {
      id,
      ...liveFilter(options),
    });
    return category ? this.#attachOne(toCatalogCategoryRecord(category), options, em) : null;
  }

  async findByIds(ids: readonly string[], options?: LookupOptions): Promise<Extended[]> {
    if (ids.length === 0) return [];
    const em = this.emFactory();
    const categories = await em.find(Category, {
      id: { $in: [...ids] },
      ...liveFilter(options),
    });
    return this.#attach(categories.map(toCatalogCategoryRecord), options, em);
  }

  async findBySlug(slug: string, options?: EntityExtensionReadOptions): Promise<Extended | null> {
    const em = this.emFactory();
    const category = await em.findOne(Category, { slug });
    return category ? this.#attachOne(toCatalogCategoryRecord(category), options, em) : null;
  }

  async countByIds(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    return this.emFactory().count(Category, { id: { $in: [...ids] } });
  }

  async listAll(options?: LookupOptions): Promise<Extended[]> {
    const em = this.emFactory();
    const categories = await em.find(
      Category,
      liveFilter(options) as FilterQuery<Category>,
      { orderBy: { sortOrder: 'asc', slug: 'asc' } },
    );
    return this.#attach(categories.map(toCatalogCategoryRecord), options, em);
  }

  /**
   * Feature 214 (`contracts/ports-and-events.md` §1) — the effective key per channel language of every
   * live category among the ids; no reachability filter; an unknown channel answers an empty map.
   */
  async effectiveUrlKeys(categoryIds: readonly string[], channelId: string): Promise<Map<string, Map<string, string>>> {
    return new CategoryUrlKeyService().effectiveKeysFor(this.emFactory(), categoryIds, channelId);
  }

  async reachableStorefrontPaths(categoryIds: readonly string[], channelId: string): Promise<Map<string, Map<string, string>>> {
    const ids = [...new Set(categoryIds)];
    if (ids.length === 0) return new Map();
    if (this.membership === undefined || this.channels === undefined) {
      throw new Error('reachableStorefrontPaths needs the channel-membership accessor and the channel lookup');
    }
    const channel = await this.channels.getById(channelId);
    if (channel === null) return new Map();
    return categoryStorefrontPaths(this.emFactory(), ids, channel, { scope: categoriesShownInChannel(this.membership, channel.id) });
  }

  async listWithInventoryThresholds(): Promise<CatalogCategoryRecord[]> {
    const categories = await this.emFactory().find(Category, {
      $or: [
        { inventoryThresholdHigh: { $ne: null } },
        { inventoryThresholdMedium: { $ne: null } },
        { inventoryThresholdLow: { $ne: null } },
      ],
    });
    return categories.map(toCatalogCategoryRecord);
  }

  async ancestorsOf(categoryId: string, options?: EntityExtensionReadOptions): Promise<Extended[]> {
    const em = this.emFactory();
    const chain: CatalogCategoryRecord[] = [];
    const seen = new Set<string>();
    let cursorId: string | null = categoryId;
    while (cursorId !== null && chain.length < MAX_ANCESTOR_DEPTH && !seen.has(cursorId)) {
      seen.add(cursorId);
      const cursor: Category | null = await em.findOne(Category, { id: cursorId });
      if (!cursor) break;
      chain.push(toCatalogCategoryRecord(cursor));
      cursorId = cursor.parentCategoryId ?? null;
    }
    return this.#attach(chain, options, em);
  }

  async #attach(
    records: CatalogCategoryRecord[],
    options: EntityExtensionReadOptions | undefined,
    em: EntityManager,
  ): Promise<Extended[]> {
    return [...(await this.extensionReads.attach(HOST, records, options, em))];
  }

  async #attachOne(
    record: CatalogCategoryRecord,
    options: EntityExtensionReadOptions | undefined,
    em: EntityManager,
  ): Promise<Extended> {
    const [attached] = await this.extensionReads.attach(HOST, [record], options, em);
    return attached ?? record;
  }

  /**
   * Feature 075 / D-87 — the `product_categories` bridge, which has no entity
   * class and was therefore joined in raw SQL by whoever needed it. `search`
   * ran this statement three times from inside its indexer.
   *
   * `em.execute` rather than `getConnection().execute`: the two are the same
   * outside a transaction and only the first joins one when the caller has it
   * open (issue #200).
   */
  async listAssignmentsForProducts(
    productIds: readonly string[],
    options?: { activeOnly?: boolean },
  ): Promise<CatalogCategoryAssignmentRecord[]> {
    if (productIds.length === 0) return [];
    const placeholders = productIds.map(() => '?').join(',');
    // Issue #1971 — a soft-deleted category is no more reachable than an inactive one.
    const activeFilter = options?.activeOnly === true ? ' and c.is_active = true and c.deleted_at is null' : '';
    const rows = await this.emFactory().execute<
      Array<{ product_id: string; category_id: string; slug: string }>
    >(
      `select pc.product_id, pc.category_id, c.slug
         from product_categories pc
         join categories c on c.id = pc.category_id
        where pc.product_id in (${placeholders})${activeFilter}`,
      [...productIds],
    );
    return rows.map((row) => ({
      productId: row.product_id,
      categoryId: row.category_id,
      slug: row.slug,
    }));
  }

  /**
   * One recursive query rather than a query per level: a subtree re-projection
   * runs on every category write, and the depth of the tree is data.
   *
   * No `is_active` / `deleted_at` filter anywhere in the walk — see the port's
   * contract. The caller re-projects *because* a category changed, and a
   * deactivation is the change that matters most.
   */
  async listProductIdsInSubtree(categoryId: string): Promise<string[]> {
    const rows = await this.emFactory().execute<Array<{ product_id: string }>>(
      `with recursive subtree as (
           select id from categories where id = ?
            union all
           select c.id from categories c join subtree s on c.parent_category_id = s.id
         )
         select distinct pc.product_id
           from product_categories pc
           join subtree s on s.id = pc.category_id`,
      [categoryId],
    );
    return rows.map((row) => row.product_id);
  }

  /** Issue #2680 — {@link listProductIdsInSubtree} over a set, in one statement. */
  async listProductIdsInSubtrees(categoryIds: readonly string[]): Promise<string[]> {
    if (categoryIds.length === 0) return [];
    const rows = await this.emFactory().execute<Array<{ product_id: string }>>(
      `with recursive subtree as (
           select id from categories where id = any(?::uuid[])
            union
           select c.id from categories c join subtree s on c.parent_category_id = s.id
         )
         select distinct pc.product_id
           from product_categories pc
           join subtree s on s.id = pc.category_id`,
      [`{${[...new Set(categoryIds)].join(',')}}`],
    );
    return rows.map((row) => row.product_id);
  }

  /**
   * The selection walk — see the port's contract for why it is not a batched
   * {@link listProductIdsInSubtree}. It skips soft-deleted categories and it
   * tolerates a cycle; the structural read above does neither, deliberately.
   *
   * It was `CatalogQueryService.expandCategoryProductIds` until
   * `specs/110-instance-repository/` T118c, reached by both composition roots
   * over the unpublished `catalogQueryPort` name and by nothing else. It is a
   * category read, so it belongs to the category read model; there is one copy.
   */
  async expandCategoryProductIds(
    categoryIds: readonly string[],
  ): Promise<Map<string, Set<string>>> {
    const result = new Map<string, Set<string>>();
    if (categoryIds.length === 0) return result;
    const em = this.emFactory();

    const requested = [...new Set(categoryIds)];
    // Descendant ids per requested root (BFS, one query per level for the
    // whole batch — the tree is shallow and this keeps the round trips flat).
    const descendants = new Map<string, string[]>();
    for (const id of requested) descendants.set(id, [id]);

    // Visited set per root. Re-parenting is guarded against cycles
    // (`category-admin.service.ts`), but that guard itself is written to
    // tolerate *pre-existing* cycles in the data, so a corrupted
    // `parent_category_id` chain is reachable here. Without this the loop
    // never terminates: it would re-query the same level forever and grow
    // `descendants` without bound.
    const seen = new Map<string, Set<string>>(requested.map((id) => [id, new Set([id])]));

    let frontier = new Map<string, string[]>(requested.map((id) => [id, [id]]));
    while (frontier.size > 0) {
      const parentIds = [...new Set([...frontier.values()].flat())];
      const children = await em.find(Category, {
        parentCategoryId: { $in: parentIds },
        deletedAt: null,
      });
      if (children.length === 0) break;
      const childrenByParent = new Map<string, string[]>();
      for (const child of children) {
        const parent = String(child.parentCategoryId);
        childrenByParent.set(parent, [...(childrenByParent.get(parent) ?? []), child.id]);
      }
      const next = new Map<string, string[]>();
      for (const [root, level] of frontier) {
        const visited = seen.get(root) ?? new Set<string>();
        const nextLevel = level
          .flatMap((id) => childrenByParent.get(id) ?? [])
          .filter((id) => !visited.has(id));
        if (nextLevel.length === 0) continue;
        for (const id of nextLevel) visited.add(id);
        seen.set(root, visited);
        descendants.set(root, [...(descendants.get(root) ?? []), ...nextLevel]);
        next.set(root, nextLevel);
      }
      frontier = next;
    }

    const allIds = [...new Set([...descendants.values()].flat())];
    const rows = await em.execute<{ category_id: string; product_id: string }[]>(
      `select category_id, product_id from product_categories
        where category_id in (${allIds.map(() => '?').join(',')})`,
      allIds,
    );
    const productsByCategory = new Map<string, string[]>();
    for (const row of rows) {
      productsByCategory.set(row.category_id, [
        ...(productsByCategory.get(row.category_id) ?? []),
        row.product_id,
      ]);
    }
    for (const id of requested) {
      const set = new Set<string>();
      for (const categoryId of descendants.get(id) ?? []) {
        for (const productId of productsByCategory.get(categoryId) ?? []) set.add(productId);
      }
      result.set(id, set);
    }
    return result;
  }

  /**
   * The one category, not its subtree — see the port's contract for why the two
   * are separate methods. `pim_ergonode` wrote this statement itself before the
   * port had it, to detach the products of a category the source tree dropped.
   */
  async listProductIdsInCategory(categoryId: string): Promise<string[]> {
    const rows = await this.emFactory().execute<Array<{ product_id: string }>>(
      'select distinct pc.product_id from product_categories pc where pc.category_id = ?',
      [categoryId],
    );
    return rows.map((row) => row.product_id);
  }

  /**
   * One grouped query rather than a count per id: the caller renders a source
   * hierarchy of a few hundred bound categories on one screen, so a count per
   * row would be a few hundred round trips every time it loads.
   */
  async countLiveProductsByCategory(
    categoryIds: readonly string[],
  ): Promise<CatalogCategoryProductCount[]> {
    if (categoryIds.length === 0) return [];
    const placeholders = categoryIds.map(() => '?').join(',');
    const rows = await this.emFactory().execute<
      Array<{ category_id: string; product_count: number }>
    >(
      `select pc.category_id, count(*)::int as product_count
         from product_categories pc
         join products p on p.id = pc.product_id and p.deleted_at is null
        where pc.category_id in (${placeholders})
        group by pc.category_id`,
      [...categoryIds],
    );
    return rows.map((row) => ({
      categoryId: row.category_id,
      productCount: Number(row.product_count),
    }));
  }
}

function liveFilter(options?: { liveOnly?: boolean }): { deletedAt?: null } {
  return options?.liveOnly ? { deletedAt: null } : {};
}

export function toCatalogCategoryRecord(category: Category): CatalogCategoryRecord {
  return {
    id: category.id,
    parentCategoryId: category.parentCategoryId ?? null,
    name: category.name,
    slug: category.slug,
    sortOrder: category.sortOrder,
    metaTitleOverride: category.metaTitleOverride ?? null,
    metaDescriptionOverride: category.metaDescriptionOverride ?? null,
    customFieldValues: category.customFieldValues ?? {},
    isActive: category.isActive,
    inventoryThresholdHigh: category.inventoryThresholdHigh ?? null,
    inventoryThresholdMedium: category.inventoryThresholdMedium ?? null,
    inventoryThresholdLow: category.inventoryThresholdLow ?? null,
    mainImageAssetId: category.mainImageAssetId ?? null,
    createdAt: category.createdAt,
    updatedAt: category.updatedAt,
    deletedAt: category.deletedAt ?? null,
  };
}
