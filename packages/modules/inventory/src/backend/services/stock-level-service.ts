import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CatalogCategoryReadPort,
  CatalogCategoryRecord,
  CatalogProductReadPort,
  OrderReadPort,
} from '@endora-commerce/contracts';
import type { ProductVariantLevelsResponse, ShareProductStockResponse, SplitProductStockResponse } from '@endora-commerce/contracts';
import { escapeLikePattern } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { makeAdjustStockLevelCommand, makeShareProductStockCommand, makeSplitProductStockCommand } from '../commands/stock-level.commands.js';
import { isUuidShape } from '@endora-commerce/contracts';
import type { VisibilityPredicate } from '@endora-commerce/contracts';
import { NO_PRODUCT_PREDICATE, clauseSql, productClause } from './admin-product-visibility.js';

export interface InventoryAdjustedEvent {
  eventId: string;
  occurredAt: string;
  productId: string;
  warehouseId: string;
  variantId: string | null;
  before: number;
  after: number;
}
import { StockLevel } from '../entities/stock-level.entity.js';
import { Warehouse, DEFAULT_WAREHOUSE_ID } from '../entities/warehouse.entity.js';
import { InventoryThreshold } from '../entities/inventory-threshold.entity.js';
import {
  resolveThresholds,
  type ResolveThresholdsInput,
  type ThresholdLevel,
} from './threshold-resolver.js';
import {
  resolveDisplayBand,
  type DisplayBand,
} from './display-band-resolver.js';
import { countedRows, perVariantProducts, productStockMode, withStableStockMode, type ProductStockMode } from './stock-scope.js';
import { cumulativeFigures, splitReserved, type SentRow } from './stock-figures.js';
import { readSentReservations } from './sent-reservations.js';
import { retireSwitchedProducts } from './retired-variants.js';

export interface PerWarehouseStockRow {
  warehouseId: string;
  warehouseCode: string;
  onHand: number;
  reserved: number;
  /** Issue #3841 — `reserved` split by whether the order is already sent, and `onHand − reserved`. */
  reservedNotSent: number;
  reservedSent: number;
  available: number;
  /** Effective low-stock threshold resolved per-warehouse (see roster docs). */
  lowStockThreshold: number | null;
}

export interface StockLevelRow {
  productId: string;
  productSku: string;
  productName: string;
  manageStock: boolean;
  backorderEnabled: boolean;
  lowStockThreshold: number | null;
  lowStockThresholdMode: 'cumulative' | 'per_warehouse';
  perWarehouse: PerWarehouseStockRow[];
  cumulativeOnHand: number;
  cumulativeReserved: number;
  cumulativeReservedNotSent: number;
  cumulativeReservedSent: number;
  cumulativeAvailable: number;
  stockMode: ProductStockMode;
  displayBand: DisplayBand;
  isLowStock: boolean;
  isOutOfStock: boolean;
}

export interface InventoryLandingKpis {
  totalProductsTracked: number;
  totalOnHand: number;
  outOfStockCount: number;
  lowStockCount: number;
  perWarehouseTotals: Array<{
    warehouseId: string;
    warehouseCode: string;
    onHand: number;
  }>;
}

export interface SetOnHandInput {
  productId: string;
  warehouseId: string;
  variantId?: string | null;
  onHand: number;
  expectedStockMode?: ProductStockMode;
}

export interface SetOnHandResult {
  before: number;
  after: number;
  productId: string;
  warehouseId: string;
  variantId: string | null;
}

/**
 * StockLevelService (US2) — read + mutate per-(product, warehouse) on-hand.
 *
 * The setter is the single point that emits `inventory.adjusted.v1` so the
 * crossing detector (US4) and the restock fan-out (US6) can react. Reserved
 * counters stay driven by the order service.
 *
 * The setter is the `stock_level.adjust` Command (issue #2474): the write, its
 * one audit entry and the event's dispatch on commit go through the Command Bus.
 */
export class StockLevelService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /**
     * `catalogProductReadPort`, owned by `catalog` (feature 075, Phase C).
     * Every roster row, every KPI and every band this service computes joins a
     * product it does not own; it used to load the entity, so an operator who
     * switched `catalog` off still got a full stock roster out of it.
     */
    private readonly catalogProducts: CatalogProductReadPort,
    /** `catalogCategoryReadPort`, owned by `catalog` — the threshold chain. */
    private readonly catalogCategories: CatalogCategoryReadPort,
    /** Issue #2474 — the bus `setOnHand` runs on. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    /**
     * Issue #3841 — `orderReadPort`, owned by `orders`, a declared dependency: which reserved
     * pieces belong to orders already sent. Resolved per use. Absent (a composition that reads no
     * roster), {@link listRoster} and {@link listVariantLevels} answer 503 rather than "0 sent".
     */
    private readonly orderReads?: Pick<OrderReadPort, 'sumSentQuantities'>,
  ) {}

  /**
   * Spec 202 (T052, FR-083) — `visible` is the caller's product predicate over
   * `"sl"."product_id"`: every count and total is of the products it lets through.
   */
  async listLandingKpis(visible: VisibilityPredicate = NO_PRODUCT_PREDICATE): Promise<InventoryLandingKpis> {
    const em = this.emFactory();
    const only = clauseSql(visible, 'where');
    const joined = clauseSql(visible, 'and');

    // `em.execute`, not `em.getKnex()`: a knex handle takes its own pooled
    // connection, so every KPI here would answer from outside a transaction the
    // caller holds open while the port reads below answer from inside it —
    // one screen, two views of the same rows (issue #207).
    const [productsTracked, totalOnHandRow, perWarehouse] = await Promise.all([
      em.execute(`select count(distinct sl.product_id) as count from stock_levels sl${only.sql}`, [...only.params]) as Promise<
        Array<{ count: string }>
      >,
      em.execute(`select sum(sl.on_hand) as sum from stock_levels sl where ${countedRows('sl')}${joined.sql}`, [...joined.params]) as Promise<
        Array<{ sum: string | null }>
      >,
      em.execute(
        `select w.id, w.code, coalesce(sum(sl.on_hand), 0) as on_hand
           from warehouses w
           left join stock_levels sl on sl.warehouse_id = w.id and ${countedRows('sl')}${joined.sql}
          group by w.id, w.code
          order by w.code`,
        [...joined.params],
      ) as Promise<Array<{ id: string; code: string; on_hand: string | null }>>,
    ]);

    const productsByOnHand = (await em.execute(
      `select sl.product_id, sum(sl.on_hand) filter (where ${countedRows('sl')}) as on_hand
         from stock_levels sl${only.sql} group by sl.product_id`,
      [...only.params],
    )) as Array<{ product_id: string; on_hand: string | null }>;

    const products = await this.catalogProducts.findByIds(
      productsByOnHand.map((r) => r.product_id),
    );
    const productById = new Map(products.map((p) => [p.id, p]));
    let outOfStock = 0;
    let lowStock = 0;
    for (const row of productsByOnHand) {
      const p = productById.get(row.product_id);
      if (!p) continue;
      if (!p.manageStock) continue;
      const onHand = Number(row.on_hand ?? 0);
      if (onHand <= 0) outOfStock += 1;
      else if (p.lowStockThreshold !== null && onHand <= p.lowStockThreshold) {
        lowStock += 1;
      }
    }

    return {
      totalProductsTracked: Number(productsTracked[0]?.count ?? 0),
      totalOnHand: Number(totalOnHandRow[0]?.sum ?? 0),
      outOfStockCount: outOfStock,
      lowStockCount: lowStock,
      perWarehouseTotals: perWarehouse.map((r) => ({
        warehouseId: r.id,
        warehouseCode: r.code,
        onHand: Number(r.on_hand ?? 0),
      })),
    };
  }

  async listRoster(filter: {
    productId?: string;
    warehouseId?: string;
    page?: number;
    pageSize?: number;
    /** Case-insensitive substring search across product SKU, name, and id. */
    q?: string;
    /** When true, return only products whose cumulative on-hand is at or
     *  below the low-stock threshold (and >0 — out-of-stock is its own filter). */
    lowOnly?: boolean;
    /** When true, return only products whose cumulative on-hand is 0
     *  (and `manageStock = true` — backorderable / unmanaged products
     *  aren't considered out). */
    outOnly?: boolean;
    /**
     * Spec 202 (T052, FR-083) — the caller's product predicate over `"p"."id"`: the roster,
     * its total and its pages are of the products it lets through.
     */
    visible?: VisibilityPredicate;
  } = {}): Promise<{ items: StockLevelRow[]; page: number; pageSize: number; total: number }> {
    const em = this.emFactory();
    const page = Math.max(0, filter.page ?? 0);
    const pageSize = Math.min(Math.max(1, filter.pageSize ?? 50), 500);

    // The visible roster is per-product (one row aggregates all warehouses
    // for that product), so we paginate over products — not over the raw
    // `stock_levels` rows. Building a single SQL aggregate gets us:
    //  1. A consistent `total` that matches the displayed item count.
    //  2. A place to push down the SKU/name search and low/out filters
    //     instead of post-filtering on the JS side.
    const trimmedQ = filter.q?.trim().toLowerCase();

    // Every value is a `?` placeholder; the clauses are this file's own text.
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.productId) {
      where.push('"p"."id" = ?');
      params.push(filter.productId);
    }
    if (filter.warehouseId) {
      where.push('"sl"."warehouse_id" = ?');
      params.push(filter.warehouseId);
    }
    const visible = productClause(filter.visible ?? NO_PRODUCT_PREDICATE);
    if (visible === false) return { items: [], page, pageSize, total: 0 };
    if (visible) {
      where.push(visible.sql);
      params.push(...visible.params);
    }
    if (trimmedQ) {
      const needle = `%${escapeLikePattern(trimmedQ)}%`;
      where.push('(LOWER("p"."sku") LIKE ? or LOWER("p"."name"::text) LIKE ? or LOWER("p"."id"::text) LIKE ?)');
      params.push(needle, needle, needle);
    }
    const having = filter.outOnly
      ? `having "p"."manage_stock" IS NOT FALSE AND COALESCE(SUM("sl"."on_hand") FILTER (WHERE ${countedRows('"sl"')}), 0) <= 0`
      : filter.lowOnly
        ? `having "p"."manage_stock" IS NOT FALSE AND "p"."low_stock_threshold" IS NOT NULL AND COALESCE(SUM("sl"."on_hand") FILTER (WHERE ${countedRows('"sl"')}), 0) > 0 AND COALESCE(SUM("sl"."on_hand") FILTER (WHERE ${countedRows('"sl"')}), 0) <= "p"."low_stock_threshold"`
        : '';
    const grouped = `select "p"."id" from "products" as "p"
        inner join "stock_levels" as "sl" on "sl"."product_id" = "p"."id"
        ${where.length > 0 ? `where ${where.join(' and ')}` : ''}
        group by "p"."id", "p"."sku", "p"."manage_stock", "p"."low_stock_threshold"
        ${having}`;

    // Total count of matching products. We wrap the grouped query in a
    // subselect so `count(*)` counts groups, not rows. Both pages run through
    // `em.execute`, so a caller inside a transaction is shown the roster that
    // transaction has written (issue #207).
    const totalRows = await em.execute<Array<{ count: string | number }>>(
      `select count(*) as "count" from (${grouped}) as "grouped"`,
      [...params],
    );
    const total = Number(totalRows[0]?.count ?? 0);

    const idRows = await em.execute<Array<{ id: string }>>(
      `${grouped} order by MAX("sl"."updated_at") DESC limit ? offset ?`,
      [...params, pageSize, page * pageSize],
    );
    const productIds = idRows.map((r) => r.id);
    if (productIds.length === 0) {
      return { items: [], page, pageSize, total };
    }

    // Pull cumulative across ALL warehouses for the candidate products so the
    // band/threshold logic uses the right total even if the filter narrowed
    // the row set.
    const idPlaceholders = productIds.map(() => '?').join(', ');
    const cumulativeRows = (await em.execute(
      `select sl.product_id, sl.warehouse_id, sl.on_hand, sl.reserved
         from (select product_id, warehouse_id,
                      sum(on_hand) filter (where ${countedRows('x')}) as on_hand,
                      sum(reserved) filter (where ${countedRows('x')} or not exists (
                        select 1 from inventory_per_variant_products pv where pv.product_id = x.product_id)) as reserved
                 from stock_levels x
                where product_id in (${idPlaceholders})
                group by product_id, warehouse_id) sl`,
      [...productIds],
    )) as Array<{ product_id: string; warehouse_id: string; on_hand: string; reserved: string }>;

    // Issue #3841 — the rows `reserved` sums above, one by one, and the sent pieces on them.
    const reservedRows = (await em.execute(
      `select x.id, x.product_id, x.variant_id, x.warehouse_id, x.reserved
         from stock_levels x
        where x.product_id in (${idPlaceholders})
          and (${countedRows('x')} or not exists (
            select 1 from inventory_per_variant_products pv where pv.product_id = x.product_id))`,
      [...productIds],
    )) as Array<{ id: string; product_id: string; variant_id: string | null; warehouse_id: string; reserved: number }>;
    const sent = await this.sentByProductWarehouse(em, reservedRows, productIds);

    const products = await this.catalogProducts.findByIds(productIds);
    const productById = new Map(products.map((p) => [p.id, p]));

    const warehouses = await em.find(Warehouse, {});
    const warehouseById = new Map(warehouses.map((w) => [w.id, w]));

    // Asked of `catalog` rather than joined out of its `product_categories`
    // table — see `resolveAvailabilityBands` for the whole reason (feature 075,
    // the `inventory` shard).
    const assignments = await this.catalogCategories.listAssignmentsForProducts(productIds);
    const categoryIdsByProduct = new Map<string, string[]>();
    for (const assignment of assignments) {
      const list = categoryIdsByProduct.get(assignment.productId) ?? [];
      list.push(assignment.categoryId);
      categoryIdsByProduct.set(assignment.productId, list);
    }
    const categoryIds = Array.from(new Set(assignments.map((a) => a.categoryId)));
    const categories = await this.catalogCategories.findByIds(categoryIds);
    const categoryById = new Map(categories.map((c) => [c.id, c]));

    const globalThresholds = await this.loadGlobalThresholds(em);

    // Pull every per-(product, warehouse) low-stock threshold for the
    // candidate products in a single round-trip. `null` means there is
    // no explicit row; callers fall back to the warehouse default.
    const perWarehouseThresholdRows = (await em.execute(
      `select product_id, warehouse_id, threshold
         from product_warehouse_low_stock_thresholds
        where product_id in (${idPlaceholders})`,
      [...productIds],
    )) as Array<{
      product_id: string;
      warehouse_id: string;
      threshold: number | string;
    }>;
    const explicitPerWarehouseThreshold = new Map<string, number>();
    for (const row of perWarehouseThresholdRows) {
      explicitPerWarehouseThreshold.set(
        `${row.product_id}:${row.warehouse_id}`,
        Number(row.threshold),
      );
    }

    const perVariant = await perVariantProducts(em, productIds);
    const items: StockLevelRow[] = [];
    for (const productId of productIds) {
      const product = productById.get(productId);
      if (!product) continue;
      const productCumulative = cumulativeRows.filter((r) => r.product_id === productId);
      const cumulativeOnHand = productCumulative.reduce(
        (sum, r) => sum + Number(r.on_hand ?? 0),
        0,
      );

      const productCategoryIds = categoryIdsByProduct.get(product.id) ?? [];
      const categoryThresholds = productCategoryIds
        .map((cid) => categoryById.get(cid))
        .filter((c): c is CatalogCategoryRecord => Boolean(c))
        .map((c) => ({
          high: c.inventoryThresholdHigh,
          medium: c.inventoryThresholdMedium,
          low: c.inventoryThresholdLow,
        }));

      const productThresholds = (await this.loadProductThresholds(em, product.id)) ?? null;

      const thresholds = resolveThresholds({
        productThresholds,
        categoryThresholds,
        globalThresholds,
      } satisfies ResolveThresholdsInput);

      const displayBand = resolveDisplayBand({
        manageStock: product.manageStock,
        cumulativeOnHand,
        thresholds,
      });

      // The Global name, one string since feature 174 (FR-031); the SKU only
      // when it is empty. Reading it as a per-locale map showed the SKU on
      // every row (issue #1808).
      const productName = product.name || product.sku;

      const mode = product.lowStockThresholdMode;

      // Resolve the effective low-stock threshold per warehouse:
      //   1. explicit row in `product_warehouse_low_stock_thresholds`
      //   2. `warehouses.default_low_stock_threshold`
      //   3. null (no threshold for that warehouse)
      // Surfaced regardless of mode so the admin UI can show / edit it.
      const perWarehouseWithThreshold = productCumulative.map((r) => {
        const explicit = explicitPerWarehouseThreshold.get(
          `${productId}:${r.warehouse_id}`,
        );
        const wh = warehouseById.get(r.warehouse_id);
        const resolved =
          explicit !== undefined ? explicit : wh?.defaultLowStockThreshold ?? null;
        const onHand = Number(r.on_hand ?? 0);
        return {
          warehouseId: r.warehouse_id,
          warehouseCode: wh?.code ?? '',
          onHand,
          ...splitReserved(onHand, Number(r.reserved ?? 0), sent.get(`${productId}:${r.warehouse_id}`) ?? 0),
          lowStockThreshold: resolved,
        };
      });

      // Top-level `lowStockThreshold` + `isLowStock` semantics depend on mode:
      //  - cumulative: one threshold against summed on-hand. Falls back to the
      //    MAX(warehouse.defaultLowStockThreshold) across the product's
      //    warehouses (most-permissive wins) when the product has none.
      //  - per_warehouse: each warehouse evaluated independently; product is
      //    "low" if ANY warehouse has on_hand > 0 and on_hand <= its threshold.
      let topLevelThreshold: number | null;
      let isLowStock = false;
      if (mode === 'per_warehouse') {
        topLevelThreshold = product.lowStockThreshold ?? null;
        for (const pw of perWarehouseWithThreshold) {
          if (
            pw.lowStockThreshold !== null &&
            pw.onHand > 0 &&
            pw.onHand <= pw.lowStockThreshold
          ) {
            isLowStock = true;
            break;
          }
        }
      } else {
        let effective = product.lowStockThreshold ?? null;
        if (effective == null) {
          let warehouseFallback: number | null = null;
          for (const pw of perWarehouseWithThreshold) {
            const wh = warehouseById.get(pw.warehouseId);
            const wt = wh?.defaultLowStockThreshold ?? null;
            if (wt != null && (warehouseFallback == null || wt > warehouseFallback)) {
              warehouseFallback = wt;
            }
          }
          effective = warehouseFallback;
        }
        topLevelThreshold = effective;
        isLowStock =
          effective !== null &&
          cumulativeOnHand > 0 &&
          cumulativeOnHand <= effective;
      }

      items.push({
        productId,
        productSku: product.sku,
        productName,
        manageStock: product.manageStock,
        backorderEnabled: product.backorderEnabled,
        lowStockThreshold: topLevelThreshold,
        lowStockThresholdMode: mode,
        perWarehouse: perWarehouseWithThreshold,
        cumulativeOnHand,
        ...cumulativeFigures(perWarehouseWithThreshold),
        stockMode: perVariant.has(productId) ? 'per_variant' : 'shared',
        displayBand,
        isLowStock: product.manageStock && isLowStock,
        isOutOfStock: product.manageStock && cumulativeOnHand <= 0,
      });
    }

    return { items, page, pageSize, total };
  }

  /**
   * Issue #3841 — the sent pieces of `rows`, by `<product id>:<warehouse id>`. Each row's sum is
   * capped at the row's own `reserved` before the rows of a warehouse are added up.
   */
  private async sentByProductWarehouse(
    em: EntityManager,
    rows: ReadonlyArray<{ id: string; product_id: string; variant_id: string | null; warehouse_id: string; reserved: number }>,
    productIds: readonly string[],
  ): Promise<Map<string, number>> {
    const sentRows: SentRow[] = rows.map((row) => ({ id: row.id, productId: row.product_id, variantId: row.variant_id, warehouseId: row.warehouse_id }));
    const placed = await readSentReservations(em, this.orderReads, sentRows, new Set(productIds));
    const out = new Map<string, number>();
    for (const row of rows) {
      const onRow = Math.min(placed.byRow.get(row.id) ?? 0, Number(row.reserved));
      if (onRow <= 0) continue;
      const key = `${row.product_id}:${row.warehouse_id}`;
      out.set(key, (out.get(key) ?? 0) + onRow);
    }
    return out;
  }

  /**
   * Replace the per-warehouse low-stock threshold map for one product.
   * Entries with `threshold === null` are deleted; the rest are upserted.
   * Warehouse rows not mentioned in `entries` are left untouched (callers
   * that want a hard replace should explicitly include `threshold: null`
   * for every (product, warehouse) they wish to clear).
   */
  async setProductWarehouseThresholds(input: {
    productId: string;
    entries: Array<{ warehouseId: string; threshold: number | null }>;
  }): Promise<void> {
    const em = this.emFactory();
    const product = await this.catalogProducts.findById(input.productId);
    if (!product) {
      throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
    }
    if (input.entries.length === 0) return;

    const warehouseIds = input.entries.map((e) => e.warehouseId);
    const warehouses = await em.find(Warehouse, { id: { $in: warehouseIds } });
    const knownWarehouseIds = new Set(warehouses.map((w) => w.id));
    for (const e of input.entries) {
      if (!knownWarehouseIds.has(e.warehouseId)) {
        throw new HttpError(
          404,
          'WAREHOUSE_NOT_FOUND',
          `Warehouse ${e.warehouseId} not found`,
        );
      }
    }

    const conn = em.getConnection();
    const txCtx = em.getTransactionContext();
    const deletes = input.entries.filter((e) => e.threshold === null);
    const upserts = input.entries.filter(
      (e): e is { warehouseId: string; threshold: number } => e.threshold !== null,
    );

    if (deletes.length > 0) {
      const placeholders = deletes.map(() => '?').join(',');
      await conn.execute(
        `delete from "product_warehouse_low_stock_thresholds"
           where "product_id" = ? and "warehouse_id" in (${placeholders})`,
        [input.productId, ...deletes.map((d) => d.warehouseId)],
        'run',
        txCtx,
      );
    }
    for (const u of upserts) {
      await conn.execute(
        `insert into "product_warehouse_low_stock_thresholds"
           ("product_id", "warehouse_id", "threshold", "created_at", "updated_at")
           values (?, ?, ?, now(), now())
         on conflict ("product_id", "warehouse_id") do update
           set "threshold" = excluded."threshold",
               "updated_at" = now()`,
        [input.productId, u.warehouseId, u.threshold],
        'run',
        txCtx,
      );
    }
  }

  async setOnHand(input: SetOnHandInput): Promise<SetOnHandResult> {
    // Outside the Command: the product is `catalog`'s, read through its port.
    const product = await this.catalogProducts.findById(input.productId);
    if (!product) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
    if (!isUuidShape(input.warehouseId)) throw new HttpError(404, 'WAREHOUSE_NOT_FOUND', 'Warehouse not found');

    // A quantity for a variant changes how the product counts its stock (issue #3558), so the id
    // has to be one of its variants.
    if (input.variantId && !(await this.catalogProducts.findVariantInProduct(input.productId, input.variantId))) {
      throw new HttpError(422, 'VALIDATION_FAILED', 'The product has no such variant.');
    }

    const change = await withStableStockMode(() =>
      this.commandBus.run(
        makeAdjustStockLevelCommand({
          productId: input.productId,
          productSku: product.sku,
          warehouseId: input.warehouseId,
          variantId: input.variantId ?? null,
          onHand: input.onHand,
          ...(input.expectedStockMode ? { expectedStockMode: input.expectedStockMode } : {}),
        }),
      ),
    );
    // Issue #3793 — the write made the product count per variant: a deleted variant's row counts nowhere.
    if (change.cumulativeBefore !== undefined) {
      await retireSwitchedProducts(this.emFactory, this.catalogProducts, [change.productId]);
    }
    return {
      before: change.before,
      after: change.after,
      productId: change.productId,
      warehouseId: change.warehouseId,
      variantId: change.variantId,
    };
  }

  /** The variants of a product with the stock each has (issue #3558). `visible` is the caller's product predicate over `"x"."product_id"`. */
  async listVariantLevels(
    productId: string,
    language: string,
    visible: VisibilityPredicate = NO_PRODUCT_PREDICATE,
  ): Promise<ProductVariantLevelsResponse['data']> {
    const product = isUuidShape(productId) ? await this.catalogProducts.findById(productId, { liveOnly: true }) : null;
    const em = this.emFactory();
    const only = clauseSql(visible, 'and');
    const seen =
      product !== null &&
      ((await em.execute(`select 1 from (select ?::uuid as product_id) x where true${only.sql}`, [product.id, ...only.params])) as unknown[]).length > 0;
    if (!seen) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product not found');

    const variants = await this.catalogProducts.listVariantsByProductIds([product.id]);
    const described = await this.catalogProducts.describeVariants(variants.map((variant) => variant.id), [language]);
    const labelById = new Map(described.map((variant) => [variant.variantId, variant.labels[language]]));
    const levels = await em.find(
      StockLevel,
      { productId: product.id, variantId: { $in: variants.map((variant) => variant.id) } },
      { orderBy: { warehouseId: 'asc' } },
    );
    const byVariant = new Map<string, StockLevel[]>();
    for (const level of levels) byVariant.set(level.variantId!, [...(byVariant.get(level.variantId!) ?? []), level]);
    const stockMode = await productStockMode(em, product.id);
    // Issue #3841 — every row of the product, the product's own included: while the variants share
    // its stock, the pieces they reserve are on the product's row.
    const allRows = (await em.execute(`select id, product_id, variant_id, warehouse_id from stock_levels where product_id = ?`, [product.id])) as Array<{
      id: string;
      product_id: string;
      variant_id: string | null;
      warehouse_id: string;
    }>;
    const placed = await readSentReservations(
      em,
      this.orderReads,
      allRows.map((row) => ({ id: row.id, productId: row.product_id, variantId: row.variant_id, warehouseId: row.warehouse_id })),
      new Set([product.id]),
    );
    const movable =
      stockMode === 'per_variant'
        ? []
        : ((await em.execute(
            `select sum(a.quantity)::int as n from stock_allocations a join stock_levels sl on sl.id = a.stock_level_id
              where sl.product_id = ? and sl.variant_id is null and a.variant_id is not null and a.released_at is null`,
            [product.id],
          )) as Array<{ n: number | null }>);
    return {
      productId: product.id,
      stockMode,
      variants: variants.map((variant) => ({
        variantId: variant.id,
        sku: variant.sku,
        label: labelById.get(variant.id) ?? variant.sku,
        levels: (byVariant.get(variant.id) ?? []).map(({ id, warehouseId, onHand, reserved }) => ({
          warehouseId,
          onHand,
          ...splitReserved(onHand, reserved, placed.byRow.get(id) ?? 0),
        })),
        sentByWarehouse: [...placed.byVariantWarehouse]
          .flatMap(([key, quantity]) => {
            const [variantId, warehouseId] = key.split(':');
            return variantId === variant.id && warehouseId && quantity > 0 ? [{ warehouseId, quantity }] : [];
          })
          .sort((a, b) => a.warehouseId.localeCompare(b.warehouseId)),
      })),
      movableReserved: Number(movable[0]?.n ?? 0),
    };
  }

  /** Returns a product to shared stock (issue #3558); answers whether that changed anything. */
  async shareProductStock(
    productId: string,
    levels: ReadonlyArray<{ warehouseId: string; onHand: number }>,
  ): Promise<ShareProductStockResponse['data']> {
    const product = isUuidShape(productId) ? await this.catalogProducts.findById(productId) : null;
    if (!product) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
    const { changed, zeroedWarehouses } = await this.commandBus.run(
      makeShareProductStockCommand({ productId: product.id, productSku: product.sku, levels }),
    );
    return { productId: product.id, stockMode: 'shared', changed, zeroedWarehouses };
  }

  /** Gives each variant of a product its own stock, all quantities at once (issue #3558). */
  async splitProductStock(
    productId: string,
    levels: ReadonlyArray<{ variantId: string; warehouseId: string; onHand: number }>,
  ): Promise<SplitProductStockResponse['data']> {
    const product = isUuidShape(productId) ? await this.catalogProducts.findById(productId, { liveOnly: true }) : null;
    if (!product) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
    const variantsNow = () => this.catalogProducts.listVariantsByProductIds([product.id]);
    const variants = await variantsNow();
    const named = new Set(levels.map((level) => level.variantId.toLowerCase()));
    if (variants.some((variant) => !named.has(variant.id))) {
      throw new HttpError(422, 'VALIDATION_FAILED', 'Give a quantity for every variant of the product; some are missing.');
    }
    if (named.size > variants.length) throw new HttpError(422, 'VALIDATION_FAILED', 'The product has no such variant.');
    const { zeroedWarehouses } = await this.commandBus.run(
      makeSplitProductStockCommand({
        productId: product.id,
        productSku: product.sku,
        levels,
        variantIds: async () => (await variantsNow()).map((variant) => variant.id),
      }),
    );
    // Issue #3793 — a deleted variant's reservation moved to a row of its own, which counts nowhere.
    await retireSwitchedProducts(this.emFactory, this.catalogProducts, [product.id]);
    return { productId: product.id, stockMode: 'per_variant', zeroedWarehouses };
  }

  /**
   * Feature 062 — batch availability indication for the external catalog
   * surface. Mirrors the storefront per-product stock readout: cumulative
   * on-hand (optionally restricted to the channel's candidate warehouses)
   * mapped through the product/category/global threshold chain to a display
   * band; `inStock` is the same channel-public flag the storefront derives
   * (`manageStock && onHand <= 0` ⇒ out of stock). Products with no stock
   * rows still get an entry (out_of_stock or `available` when unmanaged).
   */
  async resolveAvailabilityBands(
    productIds: string[],
    candidateWarehouseIds?: string[],
  ): Promise<Map<string, { band: DisplayBand; inStock: boolean }>> {
    const out = new Map<string, { band: DisplayBand; inStock: boolean }>();
    if (productIds.length === 0) return out;
    const em = this.emFactory();

    const products = await this.catalogProducts.findByIds(productIds);

    // `em.execute`, not `em.getKnex()`: a knex handle carries no transaction
    // context, so the band a caller inside a transaction is shown would be
    // computed from rows that transaction has not written yet (issue #207).
    const productPlaceholders = productIds.map(() => '?').join(', ');
    const warehouseFilter =
      candidateWarehouseIds && candidateWarehouseIds.length > 0
        ? ` and warehouse_id in (${candidateWarehouseIds.map(() => '?').join(', ')})`
        : '';
    const sumRows = (await em.execute(
      `select product_id, sum(on_hand) as on_hand
         from stock_levels sl
        where ${countedRows('sl')} and product_id in (${productPlaceholders})${warehouseFilter}
        group by product_id`,
      [...productIds, ...(warehouseFilter === '' ? [] : (candidateWarehouseIds ?? []))],
    )) as Array<{ product_id: string; on_hand: string | null }>;
    const onHandByProduct = new Map(sumRows.map((r) => [r.product_id, Number(r.on_hand ?? 0)]));

    const globalThresholds = await this.loadGlobalThresholds(em);
    const productThresholdRows = await em.find(InventoryThreshold, {
      scopeKind: 'product',
      scopeId: { $in: productIds },
    });
    const productThresholdByProduct = new Map(
      productThresholdRows.map((row) => [
        row.scopeId,
        {
          high: row.thresholdHigh ?? null,
          medium: row.thresholdMedium ?? null,
          low: row.thresholdLow ?? null,
        },
      ]),
    );

    // `product_categories` is `catalog`'s bridge table and this module used to
    // join it here in raw SQL — a boundary crossing that names no import
    // specifier, one line above the `findByIds` that already asked the owner
    // the next question (feature 075, the `inventory` shard). The port answers
    // both halves now. No `activeOnly`: a threshold set on a category an
    // operator deactivated still governs the stock band of the products in it,
    // exactly as the join this replaces did.
    const assignments = await this.catalogCategories.listAssignmentsForProducts(productIds);
    const categoryIds = Array.from(new Set(assignments.map((a) => a.categoryId)));
    const categories = await this.catalogCategories.findByIds(categoryIds);
    const categoryById = new Map(categories.map((c) => [c.id, c]));

    for (const product of products) {
      const cumulativeOnHand = onHandByProduct.get(product.id) ?? 0;
      const categoryThresholds = assignments
        .filter((a) => a.productId === product.id)
        .map((a) => categoryById.get(a.categoryId))
        .filter((c): c is CatalogCategoryRecord => Boolean(c))
        .map((c) => ({
          high: c.inventoryThresholdHigh,
          medium: c.inventoryThresholdMedium,
          low: c.inventoryThresholdLow,
        }));
      const thresholds = resolveThresholds({
        productThresholds: productThresholdByProduct.get(product.id) ?? null,
        categoryThresholds,
        globalThresholds,
      });
      const manageStock = product.manageStock;
      const band = resolveDisplayBand({ manageStock, cumulativeOnHand, thresholds });
      out.set(product.id, {
        band,
        inStock: !(manageStock && cumulativeOnHand <= 0),
      });
    }
    return out;
  }

  /**
   * Issue #3571 — `inStock` of {@link resolveAvailabilityBands} for variants, over the same
   * warehouses. One statement reads the quantities and the stock mode, so a product that switches
   * meanwhile is never read as half of each.
   */
  async resolveVariantAvailability(
    variants: ReadonlyArray<{ productId: string; variantId: string }>,
    candidateWarehouseIds: readonly string[],
  ): Promise<Map<string, { inStock: boolean }>> {
    if (variants.length === 0) return new Map();
    const products = await this.catalogProducts.findByIds([...new Set(variants.map((v) => v.productId))]);
    const unmanaged = new Set(products.filter((product) => !product.manageStock).map((product) => product.id));
    const warehouses =
      candidateWarehouseIds.length > 0
        ? ` and sl.warehouse_id in (${candidateWarehouseIds.map(() => '?').join(', ')})`
        : '';
    const rows = (await this.emFactory().execute(
      `select v.variant_id, sum(sl.on_hand) as on_hand
         from jsonb_to_recordset(?::jsonb) as v(product_id uuid, variant_id uuid)
         join stock_levels sl on sl.product_id = v.product_id and (sl.variant_id is null or sl.variant_id = v.variant_id)
        where ${countedRows('sl')}${warehouses}
        group by v.variant_id`,
      [
        JSON.stringify(variants.map((v) => ({ product_id: v.productId, variant_id: v.variantId }))),
        ...candidateWarehouseIds,
      ],
    )) as Array<{ variant_id: string; on_hand: string | null }>;
    const onHand = new Map(rows.map((row) => [row.variant_id, Number(row.on_hand ?? 0)]));
    return new Map(
      variants.map((v) => [
        v.variantId,
        { inStock: unmanaged.has(v.productId) || (onHand.get(v.variantId) ?? 0) > 0 },
      ]),
    );
  }

  private async loadGlobalThresholds(em: EntityManager): Promise<ThresholdLevel> {
    const row = await em.findOne(InventoryThreshold, { scopeKind: 'global', scopeId: null });
    return {
      high: row?.thresholdHigh ?? 100,
      medium: row?.thresholdMedium ?? 20,
      low: row?.thresholdLow ?? 1,
    };
  }

  private async loadProductThresholds(
    em: EntityManager,
    productId: string,
  ): Promise<{ high: number | null; medium: number | null; low: number | null } | undefined> {
    const row = await em.findOne(InventoryThreshold, { scopeKind: 'product', scopeId: productId });
    if (!row) return undefined;
    return {
      high: row.thresholdHigh ?? null,
      medium: row.thresholdMedium ?? null,
      low: row.thresholdLow ?? null,
    };
  }
}

export { DEFAULT_WAREHOUSE_ID };
