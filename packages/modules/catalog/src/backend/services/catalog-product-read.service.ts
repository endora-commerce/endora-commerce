import { QueryOrder, type EntityManager, type FilterQuery } from '@mikro-orm/postgresql';
import type {
  CatalogAccessoryLinkRow,
  CatalogProductPricingRef,
  CatalogAttributeValueQuery,
  CatalogAdminNamePageQuery,
  CatalogPackagingUnitRecord,
  CatalogProductLinkRow,
  CatalogProductLookupOptions,
  CatalogProductReadPort,
  CatalogProductRecord,
  CatalogProductValueOverrideRecord,
  CatalogValueOverrideLookupOptions,
  CatalogVariantDescription,
  CatalogProductVariantRecord,
  CatalogSkuMatch,
  CatalogSkuMatchOptions,
  EntityExtensionReadOptions,
  ProductType,
  ProductScopeStatus,
  ProductLinkKind,
  WithEntityExtensions,
} from '@endora-commerce/contracts';
import { isUuidShape } from '@endora-commerce/contracts';
import { lazyEntityExtensionReads, type EntityExtensionReads } from '@endora-commerce/platform/kernel';
import type { CatalogAttributeReadService } from './catalog-attribute-read.service.js';
import { AttributeSetAttribute } from '../entities/attribute-set-attribute.entity.js';
import { Product } from '../entities/product.entity.js';
import { ProductLink } from '../entities/product-link.entity.js';
import { ProductPackagingUnit } from '../entities/product-packaging-unit.entity.js';
import { ProductValueOverride } from '../entities/product-value-override.entity.js';
import { ProductVariant } from '../entities/product-variant.entity.js';
import { describeVariant, type DescribedAttribute, type YesNo } from './variant-description.js';
import { uuidArrayLiteral } from './sql-id-arrays.js';
import { isPublicLinkKind, publicLinkKindWhere } from './public-link-kinds.js';
import { predicateClause, requireVisibility, SYSTEM_PRODUCT_SCOPE, type CatalogAdminProductVisibility } from './admin-product-visibility.js';

/** The host name side-table loaders register against (`specs/187-side-table-extensions/`). */
const HOST = 'catalog.Product';

type LookupOptions = CatalogProductLookupOptions & EntityExtensionReadOptions;
type SkuLookupOptions = LookupOptions & CatalogSkuMatchOptions;
type Extended = WithEntityExtensions<CatalogProductRecord>;

/**
 * The row-level read model `catalog` publishes (feature 075, Phase P).
 *
 * Forty-six of this module's 107 inbound import sites are a read of the
 * `Product` entity, and the sixty across `Product` and `Category` together are
 * the largest single cluster in the sweep. They reduce to four questions — by
 * id, by ids, by sku, by skus — differing only in which of the three
 * soft-delete / status filters each caller happened to apply.
 *
 * That variation is the reason the filters are an **options object** rather
 * than separate methods. Sixteen call sites pass `deletedAt: null`, four also
 * pass `status: 'active'`, and the rest deliberately pass neither, because an
 * inactive or soft-deleted product still has to resolve from a historical
 * order, invoice, RFQ or shopping list. Naming the two narrowings is what
 * makes each caller's choice visible; defaulting both to `false` keeps the
 * wider read the default it already is.
 *
 * `findById`, `findByIds`, `findBySku`, `findBySkus` and `listAll` take
 * `options.include` (`specs/187-side-table-extensions/` FR-058): the products
 * the lookup answered, after its own narrowing, are handed on the entity
 * manager that found them to the platform's `entityExtensionReads`. Without
 * `include` nothing is resolved.
 */
export class CatalogProductReadService implements CatalogProductReadPort {
  readonly #sparseSearchLimit: number;
  readonly #extensionReads: EntityExtensionReads;

  constructor(
    private readonly emFactory: () => EntityManager,
    options: {
      /**
       * Feature 161 (G15): at most this many matching members, a searched page
       * is cut from the trigram hits; above it, from the ordered index walk.
       * Both answer the same page; a test forces each.
       */
      sparseSearchLimit?: number;
      /** The kernel's `entityExtensionReads`; absent in a hand-built service, which has no loader to offer. */
      extensionReads?: EntityExtensionReads;
      /**
       * Spec 202 (T043) — `product_visibility_rules`' predicates for a narrowed scope on the
       * admin-name page. Without it a narrowed scope refuses, never widens.
       */
      visibility?: CatalogAdminProductVisibility;
      /** Issue #3558 — what a variant's label is made of; absent in a hand-built service, whose labels are the stored keys and values. */
      variantLabels?: {
        readonly attributes: Pick<CatalogAttributeReadService, 'listByKeys'>;
        readonly yesNo: (language: string) => Promise<YesNo>;
      };
    } = {},
  ) {
    this.#sparseSearchLimit = options.sparseSearchLimit ?? SPARSE_SEARCH_LIMIT;
    this.#extensionReads = options.extensionReads ?? lazyEntityExtensionReads(() => undefined);
    this.#visibility = options.visibility;
    this.#variantLabels = options.variantLabels;
  }

  readonly #variantLabels: { attributes: Pick<CatalogAttributeReadService, 'listByKeys'>; yesNo: (language: string) => Promise<YesNo> } | undefined;

  readonly #visibility: CatalogAdminProductVisibility | undefined;

  async findById(id: string, options?: LookupOptions): Promise<Extended | null> {
    if (!isUuidShape(id)) return null;
    const em = this.emFactory();
    const product = await em.findOne(Product, {
      id,
      ...productFilter(options),
    });
    return product ? this.#attachOne(product, options, em) : null;
  }

  async findByIds(ids: readonly string[], options?: LookupOptions): Promise<Extended[]> {
    if (ids.length === 0) return [];
    const em = this.emFactory();
    const products = await em.find(Product, {
      id: { $in: [...ids] },
      ...productFilter(options),
    });
    return this.#attach(products, options, em);
  }

  /**
   * Issue #693 — a SKU is unique among live products only, so the wide read can meet a live
   * product and deleted ones holding the same SKU. It answers the live one, else the most
   * recently deleted, ordered so the choice is deterministic.
   */
  async findBySku(sku: string, options?: LookupOptions): Promise<Extended | null> {
    const em = this.emFactory();
    const product = await em.findOne(
      Product,
      { sku, ...productFilter(options) },
      { orderBy: LIVE_FIRST },
    );
    return product ? this.#attachOne(product, options, em) : null;
  }

  /**
   * One record per SKU, chosen as {@link findBySku} chooses it (issue #693). Issue #3410 — with
   * `matchCase: 'insensitive'`, every live product whose SKU equals a requested one ignoring
   * letter case, ordered by SKU, each with the requested SKUs it matched (`matchedSkus`).
   */
  async findBySkus(skus: readonly string[], options?: SkuLookupOptions): Promise<Array<Extended & CatalogSkuMatch>> {
    if (skus.length === 0) return [];
    const em = this.emFactory();
    if (options?.matchCase === 'insensitive') {
      const matched = await liveRowsBySkuIgnoringCase(em, 'products', skus);
      if (matched.size === 0) return [];
      const products = await em.find(
        Product,
        { id: { $in: [...matched.keys()] }, ...productFilter({ ...options, liveOnly: true }) },
        { orderBy: { sku: QueryOrder.ASC, id: QueryOrder.ASC } },
      );
      const records = await this.#attach(products, options, em);
      return records.map((record) => ({ ...record, matchedSkus: matched.get(record.id) ?? [] }));
    }
    const products = await em.find(
      Product,
      { sku: { $in: [...skus] }, ...productFilter(options) },
      { orderBy: LIVE_FIRST },
    );
    return this.#attach(firstPerSku(products), options, em);
  }

  async countByIds(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    return this.emFactory().count(Product, { id: { $in: [...ids] } });
  }

  async listAll(options?: LookupOptions): Promise<Extended[]> {
    const em = this.emFactory();
    const products = await em.find(
      Product,
      productFilter(options) as FilterQuery<Product>,
      { orderBy: { sku: 'asc' } },
    );
    return this.#attach(products, options, em);
  }

  async #attach(
    products: readonly Product[],
    options: EntityExtensionReadOptions | undefined,
    em: EntityManager,
  ): Promise<Extended[]> {
    return [...(await this.#extensionReads.attach(HOST, products.map(toCatalogProductRecord), options, em))];
  }

  async #attachOne(product: Product, options: EntityExtensionReadOptions | undefined, em: EntityManager): Promise<Extended> {
    const record = toCatalogProductRecord(product);
    const [attached] = await this.#extensionReads.attach(HOST, [record], options, em);
    return attached ?? record;
  }

  /**
   * Issue #416 — one statement over `products`, no entity built: the price
   * surface's worker reads it per whole build, and `listAll` hydrated every
   * product (3.8 s for 50 000) to use three fields.
   */
  async listPricingRefs(): Promise<CatalogProductPricingRef[]> {
    const rows = await this.emFactory().execute<PricingRefRow[]>(
      `select "id", "type", "attribute_values" from "products" order by "id"`,
    );
    return rows.map(toPricingRef);
  }

  async findPricingRefsByIds(ids: readonly string[]): Promise<CatalogProductPricingRef[]> {
    if (ids.length === 0) return [];
    // One array parameter, whatever the size of the set: a whole build's
    // candidates can be the catalogue (review 2 of #424).
    const rows = await this.emFactory().execute<PricingRefRow[]>(
      `select "id", "type", "attribute_values" from "products" where "id" = any(?::uuid[]) order by "id"`,
      [uuidArrayLiteral([...new Set(ids)])],
    );
    return rows.map(toPricingRef);
  }

  /**
   * Spec 202 R-11 — the stored channel cell (scope level `channel`) per product; `null` = inherit.
   * One statement, on the caller's entity manager when given so a writer reads its own transaction.
   */
  async listChannelStatuses(
    salesChannelId: string,
    productIds: readonly string[],
    options?: { em?: unknown },
  ): Promise<Map<string, ProductScopeStatus | null>> {
    const ids = [...new Set(productIds)];
    const out = new Map<string, ProductScopeStatus | null>(ids.map((id) => [id, null]));
    const valid = ids.filter(isUuidShape);
    if (valid.length === 0 || !isUuidShape(salesChannelId)) return out;
    const em = (options?.em as EntityManager | undefined) ?? this.emFactory();
    const rows = await em.execute<Array<{ product_id: string; status: ProductScopeStatus | null }>>(
      `select "product_id", "status" from "product_channel_scopes"
        where "sales_channel_id" = ? and "product_id" = any(?::uuid[])`,
      [salesChannelId, uuidArrayLiteral(valid)],
    );
    for (const r of rows) out.set(r.product_id, r.status);
    return out;
  }

  async listVariantsByProductIds(
    productIds: readonly string[],
  ): Promise<CatalogProductVariantRecord[]> {
    if (productIds.length === 0) return [];
    const variants = await this.emFactory().find(
      ProductVariant,
      { parentProductId: { $in: [...productIds] } },
      { orderBy: { sku: 'asc' } },
    );
    return variants.map(toCatalogProductVariantRecord);
  }

  async describeVariants(
    variantIds: readonly string[],
    languages: readonly string[],
  ): Promise<CatalogVariantDescription[]> {
    const ids = [...new Set(variantIds)].filter(isUuidShape);
    if (ids.length === 0) return [];
    const em = this.emFactory();
    const variants = await em.find(ProductVariant, { id: { $in: ids } });
    if (variants.length === 0) return [];
    const [views, products] = await Promise.all([
      this.#variantLabels?.attributes.listByKeys([...new Set(variants.flatMap((v) => Object.keys(v.variantAttributeValues ?? {})))]) ?? [],
      em.find(Product, { id: { $in: [...new Set(variants.map((v) => v.parentProductId))] } }, { fields: ['id', 'attributeSetId'] }),
    ]);
    const setOf = new Map(products.map((product) => [product.id, product.attributeSetId]));
    const members = await em.find(AttributeSetAttribute, { attributeSetId: { $in: [...new Set(setOf.values())] } });
    const attributesOf = new Map<string, Map<string, DescribedAttribute>>();
    for (const setId of new Set(setOf.values())) {
      const positions = new Map(
        members.filter((m) => m.attributeSetId === setId).map((m) => [m.customFieldDefinitionId, m.position]),
      );
      attributesOf.set(
        setId,
        new Map(
          views.map((view) => [
            view.key,
            { ...view, position: positions.get(view.customFieldDefinitionId) ?? Number.MAX_SAFE_INTEGER },
          ]),
        ),
      );
    }
    const spoken = new Map<string, YesNo>();
    for (const language of languages) {
      spoken.set(language, (await this.#variantLabels?.yesNo(language)) ?? { yes: 'Yes', no: 'No' });
    }
    return variants.map((variant) =>
      describeVariant(variant, attributesOf.get(setOf.get(variant.parentProductId) ?? '') ?? new Map(), spoken),
    );
  }

  /**
   * One variant per SKU: the live one, else the most recently deleted (issue #693) — a variant
   * is deleted with its product, and its SKU may then be reused by a live variant.
   */
  async findVariantsBySkus(
    skus: readonly string[],
    options?: CatalogSkuMatchOptions,
  ): Promise<Array<CatalogProductVariantRecord & CatalogSkuMatch>> {
    if (skus.length === 0) return [];
    if (options?.matchCase === 'insensitive') {
      // Issue #3410 — every live variant whose SKU equals a requested one ignoring letter case,
      // with the requested SKUs it matched.
      const em = this.emFactory();
      const matched = await liveRowsBySkuIgnoringCase(em, 'product_variants', skus);
      if (matched.size === 0) return [];
      const variants = await em.find(
        ProductVariant,
        { id: { $in: [...matched.keys()] }, deletedAt: null },
        { orderBy: { sku: QueryOrder.ASC, id: QueryOrder.ASC } },
      );
      return variants.map((variant) => ({
        ...toCatalogProductVariantRecord(variant),
        matchedSkus: matched.get(variant.id) ?? [],
      }));
    }
    const variants = await this.emFactory().find(
      ProductVariant,
      { sku: { $in: [...skus] } },
      { orderBy: LIVE_FIRST },
    );
    return firstPerSku(variants).map(toCatalogProductVariantRecord);
  }

  async findVariantInProduct(
    parentProductId: string,
    variantId: string,
  ): Promise<CatalogProductVariantRecord | null> {
    const variant = await this.emFactory().findOne(ProductVariant, {
      id: variantId,
      parentProductId,
    });
    return variant ? toCatalogProductVariantRecord(variant) : null;
  }

  async findPackagingUnitInProduct(
    productId: string,
    packagingUnitId: string,
  ): Promise<CatalogPackagingUnitRecord | null> {
    const unit = await this.emFactory().findOne(ProductPackagingUnit, {
      id: packagingUnitId,
      productId,
    });
    return unit ? toCatalogPackagingUnitRecord(unit) : null;
  }

  /**
   * Feature 155 — one query over every given product, ordered by product id,
   * then position, then name (`contracts/catalog-api.md` §5). No policy: the
   * caller passes ids it has already vetted (threat F12).
   */
  async listPackagingUnitsByProductIds(
    productIds: readonly string[],
  ): Promise<CatalogPackagingUnitRecord[]> {
    if (productIds.length === 0) return [];
    const units = await this.emFactory().find(
      ProductPackagingUnit,
      { productId: { $in: [...productIds] } },
      { orderBy: { productId: 'asc', position: 'asc', name: 'asc' } },
    );
    return units.map(toCatalogPackagingUnitRecord);
  }

  async listLinksBySourceIds(
    sourceProductIds: readonly string[],
    kind?: ProductLinkKind,
  ): Promise<CatalogProductLinkRow[]> {
    if (sourceProductIds.length === 0) return [];
    // Spec 208 (FR-035, S3) — the positive allow-list of public kinds: never an `accessory`.
    const links = await this.emFactory().find(
      ProductLink,
      {
        sourceProductId: { $in: [...sourceProductIds] },
        ...publicLinkKindWhere(kind),
      },
      { orderBy: { position: 'asc', id: 'asc' } },
    );
    return links.flatMap((link) => {
      const kind = link.kind;
      return isPublicLinkKind(kind) ? [toCatalogProductLinkRow(link, kind)] : [];
    });
  }

  /**
   * Spec 208 (R-5) — the admin-only accessory links out of the given products, by position then id. No
   * policy: the caller passes ids it has already vetted (see the port).
   */
  async listAccessoryLinksBySourceIds(sourceProductIds: readonly string[]): Promise<CatalogAccessoryLinkRow[]> {
    if (sourceProductIds.length === 0) return [];
    const links = await this.emFactory().find(
      ProductLink,
      { sourceProductId: { $in: [...sourceProductIds] }, kind: 'accessory' },
      { orderBy: { position: 'asc', id: 'asc' } },
    );
    return links.map((l) => ({
      id: l.id,
      sourceProductId: l.sourceProductId,
      targetProductId: l.targetProductId,
      position: l.position,
    }));
  }

  async listValueOverridesByProductIds(
    productIds: readonly string[],
    options: CatalogValueOverrideLookupOptions = {},
  ): Promise<CatalogProductValueOverrideRecord[]> {
    if (productIds.length === 0) return [];
    const overrides = await this.emFactory().find(ProductValueOverride, {
      productId: { $in: [...productIds] },
      ...(options.channelId !== undefined ? { channelId: options.channelId } : {}),
    });
    return overrides.map(toCatalogProductValueOverrideRecord);
  }

  /**
   * Feature 148 — the products an attribute value selects, structurally (see
   * the port). One statement over the product's own JSONB; the `jsonb` forms
   * keep a stored string `"true"` from matching a boolean selection and a
   * scalar from matching an array one.
   */
  async listProductIdsByAttributeValue(query: CatalogAttributeValueQuery): Promise<string[]> {
    const predicate =
      query.match === 'array'
        ? `jsonb_typeof(p.attribute_values -> ?) = 'array' and (p.attribute_values -> ?) @> jsonb_build_array(?::text)`
        : query.match === 'boolean'
          ? `(p.attribute_values -> ?) = to_jsonb(?::boolean) and (p.attribute_values -> ?) is not null`
          : `(p.attribute_values -> ?) = to_jsonb(?::text) and (p.attribute_values -> ?) is not null`;
    const params =
      query.match === 'array'
        ? [query.key, query.key, query.value]
        : query.match === 'boolean'
          ? [query.key, query.value === 'true', query.key]
          : [query.key, query.value, query.key];
    const rows = await this.emFactory().execute<Array<{ id: string }>>(
      `select p.id from products p where ${predicate}`,
      params,
    );
    return rows.map((row) => row.id);
  }

  /**
   * Feature 161 (G15, `specs/161-price-book-editor/research.md` R14) — a page
   * of the products the caller's membership seam names, by the stored admin
   * name key (`products_admin_order_<lang>`), then SKU, then id.
   *
   * - Without a search: **one** statement — the page walks the order index
   *   and probes the seam as a hashed sub-plan (`(p.id in (…)) is true`, which
   *   keeps the planner from turning it into a join that would sort), with the
   *   count beside it unless `withTotal` is `false`.
   * - With a search: a count of the matching members, then the page — from the
   *   trigram hits when at most `sparseSearchLimit` match (few rows, sorted),
   *   from the ordered walk otherwise (the first rows come quickly). The term
   *   is folded by the same `catalog_admin_fold` the stored key is, and matched
   *   literally (`%`, `_` and `\\` escaped); a variant's SKU finds its product.
   */
  async pageProductsByAdminName(query: CatalogAdminNamePageQuery): Promise<{ ids: string[]; total: number | null }> {
    // Feature 174 (data-model §1, FR-031): one key over the Global name for every admin language.
    const key = `p."admin_name_key"`;
    const searchKey = `p."admin_search_key"`;
    const order = `${key}, p."sku", p."id"`;
    const offset = Math.max(0, Math.floor(query.offset));
    const limit = Math.max(0, Math.floor(query.limit));
    const em = this.emFactory();
    const term = query.search?.trim() ?? '';
    // Spec 202 (T043, FR-030) — the caller's visibility, inside every statement: page and total.
    const scope = query.scope ?? SYSTEM_PRODUCT_SCOPE;
    const narrowing = requireVisibility(this.#visibility, scope);
    const visible = narrowing ? predicateClause(narrowing.productPredicate(scope, { productId: '"p"."id"' })) : null;
    if (visible === false) return { ids: [], total: query.withTotal === false && term.length === 0 ? null : 0 };
    const member = `(p."id" in (${query.membership.sql})) is true${visible ? ` and ${visible.sql}` : ''}`;
    const memberParams = [...query.membership.params, ...(visible ? visible.params : [])];

    if (term.length === 0) {
      const withTotal = query.withTotal !== false;
      const rows = await withSort(em, false, (tx) =>
        tx.execute<Array<{ total: number | null; ids: string[] | null }>>(
          `select ${withTotal ? `(select count(*)::int from "products" p where ${member})` : 'null::int'} as "total",
                  array(select p."id" from "products" p where ${member} order by ${order} offset ? limit ?) as "ids"`,
          [...(withTotal ? memberParams : []), ...memberParams, offset, limit],
        ),
      );
      const row = rows[0];
      return { ids: row?.ids ?? [], total: withTotal ? Number(row?.total ?? 0) : null };
    }

    const literal = term.replace(/[\\%_]/g, (c) => `\\${c}`);
    const matches = `(${searchKey} like '%' || catalog_admin_fold(?) || '%'
                      or (p."id" in (select v."parent_product_id" from "product_variants" v
                                      where lower(v."sku") like '%' || lower(?) || '%')) is true)`;
    const counted = await em.execute<Array<{ n: number }>>(
      `select count(*)::int as "n" from "products" p where ${member} and ${matches}`,
      [...memberParams, literal, literal],
    );
    const total = Number(counted[0]?.n ?? 0);
    if (total === 0 || offset >= total || limit === 0) return { ids: [], total };
    const page =
      total <= this.#sparseSearchLimit
        ? // Few matches: the trigram hits, materialised, then the members among them sorted.
          // The sort this needs stays on — set explicitly, so both strategies issue
          // the same statements whatever the count picked.
          await withSort(em, true, (tx) =>
            tx.execute<Array<{ id: string }>>(
              `with "hits" as materialized (
                 select p."id", ${key} as "k", p."sku" from "products" p where ${matches}${visible ? ` and ${visible.sql}` : ''}
               )
               select h."id" from "hits" h
                where (h."id" in (${query.membership.sql})) is true
                order by h."k", h."sku", h."id" offset ? limit ?`,
              [literal, literal, ...(visible ? visible.params : []), ...query.membership.params, offset, limit],
            ),
          )
        : // Many: walk the order index, keeping the matching members.
          await withSort(em, false, (tx) =>
            tx.execute<Array<{ id: string }>>(
              `select p."id" from "products" p where ${member} and ${matches} order by ${order} offset ? limit ?`,
              [...memberParams, literal, literal, offset, limit],
            ),
          );
    return { ids: page.map((r) => r.id), total };
  }
}

/**
 * Run an ordered page statement with the sort `off` — as an **index walk** of
 * `products_admin_order_<lang>` — feature 161, G15 (Checkpoint 2b).
 *
 * The page orders by exactly that index, so walking it reads the members in
 * order and stops at `offset + limit`; a sort reads and sorts every member
 * instead. The planner cannot be trusted to see that: the hashed membership
 * filter is estimated at a fixed half of the table, and on a table not yet
 * analysed (right after a bulk import) it assumes a few thousand rows and an
 * empty visibility map, so it prices the walk above a seq scan plus a sort and
 * picks the sort — measured on 50 000 products: 84–92 ms with the sort, 32 ms
 * walking after `VACUUM ANALYZE`, 59 ms walking before it (50 003 heap
 * fetches, all buffer hits). No query shape tried (a fenced ordered subquery,
 * `limit all`, a keyset walk in 2 000-row index-range chunks) keeps the walk on
 * unanalysed data, so the statement runs in its own transaction with
 * `set local enable_sort = off`: the setting ends with that transaction, and
 * with the ordered index there the walk is the plan that remains.
 *
 * The sparse strategy (trigram hits, materialised) must sort — there is no
 * index on a materialised set, and with the sort off the planner abandons the
 * trigram index instead (measured: ≈ 400 ms) — so it runs with `on`, restated
 * so that both strategies issue the same statements.
 */
async function withSort<T>(em: EntityManager, sort: boolean, run: (tx: EntityManager) => Promise<T>): Promise<T> {
  return em.transactional(async (tx) => {
    await tx.execute(`set local enable_sort = ${sort ? 'on' : 'off'}`);
    return run(tx);
  });
}

/** Feature 161 (G15): the most matching members a searched page is cut from the trigram hits for. */
export const SPARSE_SEARCH_LIMIT = 2000;

/**
 * Issue #693 — live rows first (`deleted_at` null sorts first under `desc nulls first`), then the
 * most recently deleted, then by id: the order a lookup by SKU takes its one row in.
 */
const LIVE_FIRST = { deletedAt: QueryOrder.DESC_NULLS_FIRST, id: QueryOrder.ASC } as const;

/**
 * Issue #3410 — the live rows of `table` whose SKU equals one of `skus` ignoring letter case: row
 * id → the requested SKUs it matched, each once, sorted. Both sides are lowered by Postgres, in one
 * query, so the grouping a caller reads is the database's (`CatalogSkuMatch`), never JavaScript's
 * `toLowerCase()`. `lower("sku")` and `"deleted_at" is null` are the expression and predicate of
 * `products_sku_lower_live_index` / `product_variants_sku_lower_live_index`, so each requested SKU
 * is an index probe; the SKUs are bound as one array parameter whatever their number.
 */
async function liveRowsBySkuIgnoringCase(
  em: EntityManager,
  table: 'products' | 'product_variants',
  skus: readonly string[],
): Promise<Map<string, string[]>> {
  const rows = await em.execute<Array<{ id: string; matched: string[] }>>(
    `select t."id", array_agg(distinct r."sku" order by r."sku") as "matched"
       from unnest(?::text[]) as r("sku")
       join "${table}" t on lower(t."sku") = lower(r."sku")
      where t."deleted_at" is null
      group by t."id"`,
    [uuidArrayLiteral([...new Set(skus)])],
  );
  return new Map(rows.map((row) => [row.id, row.matched]));
}

/** The first row of each SKU, in the order given. */
function firstPerSku<T extends { sku: string }>(rows: readonly T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (seen.has(row.sku)) return false;
    seen.add(row.sku);
    return true;
  });
}

/**
 * `{}` by default — the wider read. `liveOnly` drops soft-deleted rows,
 * `activeOnly` implies it and narrows to `status === 'active'`; a caller
 * asking for active rows never wants the deleted ones as well, and letting the
 * two be set independently would publish a combination nobody means.
 */
function productFilter(
  options?: CatalogProductLookupOptions,
): { deletedAt?: null; status?: 'active' } {
  if (options?.activeOnly) return { deletedAt: null, status: 'active' };
  if (options?.liveOnly) return { deletedAt: null };
  return {};
}

interface PricingRefRow {
  id: string;
  type: ProductType;
  attribute_values: Record<string, unknown> | null;
}

function toPricingRef(row: PricingRefRow): CatalogProductPricingRef {
  return { id: row.id, type: row.type, attributeValues: row.attribute_values ?? {} };
}

export function toCatalogProductRecord(product: Product): CatalogProductRecord {
  return {
    id: product.id,
    sku: product.sku,
    slug: product.slug,
    type: product.type,
    status: product.status,
    name: product.name,
    description: product.description,
    stockMode: product.stockMode ?? null,
    visibility: product.visibility,
    attributeValues: product.attributeValues ?? {},
    allowedOrganizationIds: product.allowedOrganizationIds ?? [],
    attributeSetId: product.attributeSetId,
    downloadAssetId: product.downloadAssetId ?? null,
    downloadUrl: product.downloadUrl ?? null,
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
    archivedAt: product.archivedAt ?? null,
    deletedAt: product.deletedAt ?? null,
    manageStock: product.manageStock,
    backorderEnabled: product.backorderEnabled,
    lowStockThreshold: product.lowStockThreshold ?? null,
    lowStockThresholdMode: product.lowStockThresholdMode,
    fulfilmentStrategy: product.fulfilmentStrategy ?? null,
    fulfilmentStrategyWarehouseOrder: product.fulfilmentStrategyWarehouseOrder ?? null,
    minOrderQuantity: product.minOrderQuantity ?? null,
    returnable: product.returnable,
    publishFrom: product.publishFrom ?? null,
    publishUntil: product.publishUntil ?? null,
  };
}

export function toCatalogProductVariantRecord(
  variant: ProductVariant,
): CatalogProductVariantRecord {
  return {
    id: variant.id,
    parentProductId: variant.parentProductId,
    sku: variant.sku,
    variantAttributeValues: variant.variantAttributeValues ?? {},
    stockLevel: variant.stockLevel ?? null,
    createdAt: variant.createdAt,
    updatedAt: variant.updatedAt,
  };
}

export function toCatalogPackagingUnitRecord(
  unit: ProductPackagingUnit,
): CatalogPackagingUnitRecord {
  return {
    id: unit.id,
    productId: unit.productId,
    name: unit.name,
    baseQuantity: unit.baseQuantity,
    position: unit.position,
    isDefault: unit.isDefault,
    createdAt: unit.createdAt,
    updatedAt: unit.updatedAt,
    minOrderUnits: unit.minOrderUnits ?? null,
  };
}

/** Spec 208 — the caller has narrowed the stored kind to a public one (`isPublicLinkKind`). */
export function toCatalogProductLinkRow(link: ProductLink, kind: ProductLinkKind): CatalogProductLinkRow {
  return {
    id: link.id,
    sourceProductId: link.sourceProductId,
    targetProductId: link.targetProductId,
    kind,
    position: link.position,
  };
}

export function toCatalogProductValueOverrideRecord(
  override: ProductValueOverride,
): CatalogProductValueOverrideRecord {
  return {
    id: override.id,
    productId: override.productId,
    attributeKey: override.attributeKey,
    channelId: override.channelId,
    languageCode: override.languageCode ?? null,
    value: override.value,
  };
}
