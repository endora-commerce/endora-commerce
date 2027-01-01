import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogProductRecord, VisibilityPredicate } from '@endora-commerce/contracts';
import { clauseSql } from './admin-product-visibility.js';
import { countedRows } from './stock-scope.js';

/**
 * When is a product low on stock — issue #4013. The one place that says so: the stock list's mark,
 * its filter and its count, the catalogue's filter, the report and the e-mails all ask here. The
 * rule stands twice, once for the process ({@link lowStockOf}) and once for a statement that filters
 * and pages in the database ({@link lowStockSql}); change both together.
 * `backend/test/contract/inventory/low-stock-one-rule.test.ts` asks both about the same products.
 *
 * - One threshold for the total (`cumulative`): the product's own, else the highest default of the
 *   warehouses it has a stock row in. Low is a total above 0 and at the threshold or below it.
 * - Thresholds per warehouse (`per_warehouse`): the product's for the warehouse, else the
 *   warehouse's default. Low is one warehouse or more above 0 and at its threshold or below it.
 *   The product's own threshold, which may be left from before, is not read.
 */
export type LowStockProduct = Pick<CatalogProductRecord, 'manageStock' | 'lowStockThreshold' | 'lowStockThresholdMode'>;

/** What counts of one product in one warehouse, with the two thresholds that may hold there. */
export interface WarehouseStock {
  readonly warehouseId: string;
  readonly code: string;
  readonly name: string;
  readonly onHand: number;
  /** The product's own threshold for this warehouse. */
  readonly explicitThreshold: number | null;
  /** The warehouse's default. */
  readonly defaultThreshold: number | null;
}

/** A warehouse at its threshold or below it. */
export interface LowStockWarehouse {
  readonly warehouseId: string;
  readonly code: string;
  readonly name: string;
  readonly onHand: number;
  readonly threshold: number;
}

export interface LowStockAnswer {
  /** At the threshold or below it, and not at 0: what the stock list marks. */
  readonly isLow: boolean;
  /** At the threshold or below it, 0 included: what the report lists. */
  readonly isReached: boolean;
  readonly onHand: number;
  /** The threshold of the total; `null` when there is none, and with thresholds per warehouse. */
  readonly threshold: number | null;
  /** With thresholds per warehouse: the warehouses at theirs or below it. */
  readonly warehouses: readonly LowStockWarehouse[];
}

/** The threshold that holds for a product in a warehouse when its thresholds are per warehouse. */
export function warehouseThreshold(stock: Pick<WarehouseStock, 'explicitThreshold' | 'defaultThreshold'>): number | null {
  return stock.explicitThreshold ?? stock.defaultThreshold;
}

/** The threshold that holds for the product's total. */
function totalThreshold(product: LowStockProduct, stock: readonly WarehouseStock[]): number | null {
  if (product.lowStockThreshold !== null) return product.lowStockThreshold;
  const defaults = stock.flatMap((one) => (one.defaultThreshold === null ? [] : [one.defaultThreshold]));
  return defaults.length === 0 ? null : Math.max(...defaults);
}

/** `stock` is one entry per warehouse the product has a stock row in. */
export function lowStockOf(product: LowStockProduct, stock: readonly WarehouseStock[]): LowStockAnswer {
  const onHand = stock.reduce((sum, one) => sum + one.onHand, 0);
  if (product.lowStockThresholdMode === 'per_warehouse') {
    const warehouses = stock.flatMap(({ warehouseId, code, name, onHand: here, ...thresholds }) => {
      const threshold = warehouseThreshold(thresholds);
      return threshold === null || here > threshold ? [] : [{ warehouseId, code, name, onHand: here, threshold }];
    });
    return {
      isLow: product.manageStock && warehouses.some((one) => one.onHand > 0),
      isReached: product.manageStock && warehouses.length > 0,
      onHand,
      threshold: null,
      warehouses,
    };
  }
  const threshold = totalThreshold(product, stock);
  const isReached = product.manageStock && threshold !== null && onHand <= threshold;
  return { isLow: isReached && onHand > 0, isReached, onHand, threshold, warehouses: [] };
}

/** What a product had before a change: its total, and its quantity in the warehouses that changed. */
export interface StockBefore {
  readonly onHand: number;
  /** A warehouse that is not here had what it has now. */
  readonly byWarehouse: ReadonlyMap<string, number>;
}

/**
 * What a change took to its threshold or below it: the total, or, with thresholds per warehouse, the
 * warehouses that were above theirs. `null` when it took nothing there, so a product that stays low
 * is not announced again. 0 counts: a fall from above the threshold straight to 0 is one too.
 */
export function loweredBy(product: LowStockProduct, before: StockBefore, stock: readonly WarehouseStock[]): LowStockAnswer | null {
  const now = lowStockOf(product, stock);
  if (!now.isReached) return null;
  if (now.threshold !== null) return before.onHand > now.threshold ? now : null;
  const warehouses = now.warehouses.filter((one) => (before.byWarehouse.get(one.warehouseId) ?? one.onHand) > one.threshold);
  return warehouses.length === 0 ? null : { ...now, warehouses };
}

/**
 * The stock of products per warehouse, one row for each warehouse a product has a stock row in, with
 * the thresholds that may hold there. `where` is this module's own SQL over the alias `sl`.
 */
function warehouseStockSql(where: string): string {
  return (
    `select g.product_id, g.warehouse_id, w.code, w.name, g.on_hand,` +
    ` t.threshold as explicit_threshold, w.default_low_stock_threshold as default_threshold` +
    ` from (select sl.product_id, sl.warehouse_id, coalesce(sum(sl.on_hand) filter (where ${countedRows('sl')}), 0) as on_hand` +
    ` from stock_levels sl${where} group by sl.product_id, sl.warehouse_id) g` +
    ` join warehouses w on w.id = g.warehouse_id` +
    ` left join product_warehouse_low_stock_thresholds t on t.product_id = g.product_id and t.warehouse_id = g.warehouse_id`
  );
}

/**
 * {@link lowStockOf}'s `isLow` as a condition on a row of products, for a statement that filters in
 * the database. The names are the caller's columns, written as they stand; `mode` `null` judges
 * every product as one with a threshold for its total.
 */
export function lowStockSql(columns: { productId: string; manageStock: string; threshold: string; mode: string | null }): string {
  const total = `sum(ws.on_hand) > 0 and sum(ws.on_hand) <= coalesce(${columns.threshold}, max(ws.default_threshold))`;
  const any = `bool_or(ws.on_hand > 0 and ws.on_hand <= coalesce(ws.explicit_threshold, ws.default_threshold))`;
  const low = columns.mode === null ? total : `case when ${columns.mode} = 'per_warehouse' then ${any} else ${total} end`;
  // Asked once for the statement: without any default, the products that have no threshold of their
  // own are passed over before their stock is read. It changes no answer.
  const mayHaveThreshold =
    `(${columns.threshold} is not null or exists (select 1 from warehouses wd where wd.default_low_stock_threshold is not null)` +
    `${columns.mode === null ? '' : ` or ${columns.mode} = 'per_warehouse'`})`;
  return (
    `(${columns.manageStock} is not false and ${mayHaveThreshold} and exists (select 1 from ` +
    `(${warehouseStockSql(` where sl.product_id = ${columns.productId}`)}) ws having ${low}))`
  );
}

interface WarehouseStockRow {
  product_id: string;
  warehouse_id: string;
  code: string;
  name: string;
  on_hand: string | number;
  explicit_threshold: string | number | null;
  default_threshold: string | number | null;
}

/**
 * The stock {@link lowStockOf} judges, by product: of `productIds`, or of every product that
 * `visible`, a predicate over `"sl"."product_id"`, lets through. Warehouses in the order of their codes.
 */
export async function readWarehouseStock(
  em: EntityManager,
  of: { productIds: readonly string[] } | { visible: VisibilityPredicate },
): Promise<Map<string, WarehouseStock[]>> {
  if ('productIds' in of && of.productIds.length === 0) return new Map();
  const where =
    'productIds' in of
      ? { sql: ' where sl.product_id in (select (jsonb_array_elements_text(?::jsonb))::uuid)', params: [JSON.stringify([...new Set(of.productIds)])] }
      : clauseSql(of.visible, 'where');
  // `em.execute`, not `em.getKnex()`: a knex handle takes its own pooled connection, so the answer
  // would come from outside a transaction the caller holds open (issue #207).
  const rows = (await em.execute(`${warehouseStockSql(where.sql)} order by w.code`, [...where.params])) as WarehouseStockRow[];
  const stock = new Map<string, WarehouseStock[]>();
  for (const row of rows) {
    const list = stock.get(row.product_id) ?? [];
    list.push({
      warehouseId: row.warehouse_id,
      code: row.code,
      name: row.name,
      onHand: Number(row.on_hand),
      explicitThreshold: row.explicit_threshold === null ? null : Number(row.explicit_threshold),
      defaultThreshold: row.default_threshold === null ? null : Number(row.default_threshold),
    });
    stock.set(row.product_id, list);
  }
  return stock;
}
