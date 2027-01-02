import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  StockSettlement,
  StockSettlementApplied,
  StockSettlementItem,
  StockSettlementItemsQuery,
  StockSettlementProductChange,
} from '@endora-commerce/contracts';
import type { SentStockSettlementProduct } from '@endora-commerce/mod-inventory/ports';
import { reasonsOfSettlement } from '../commands/order-stock-settlement.commands.js';
import {
  OPEN_STOCK_SETTLEMENT_STATUSES,
  OrderStockSettlement,
  type OrderStockSettlementApplied,
  type OrderStockSettlementTotals,
} from '../entities/order-stock-settlement.entity.js';

/**
 * Issue #3898, part 3 — a stock settlement as the admin screen reads it: where it stands, its totals
 * with the products' names, its progress per state, its reasons, and its items, a page at a time,
 * filtered by outcome, reason and state. Reads only.
 *
 * The names are other modules': the products' through `catalog`'s port, the warehouses' through
 * `inventory`'s. An item's order is named only for a reader who may read orders. The moments are
 * served with the shop's time zone to show them in.
 *
 * **A settlement is read from its own row** (issue #3964): the screen reads it every few seconds while
 * it is prepared or applied, so its progress is the one the batches keep on the row, its reasons are
 * the ones counted at the preview's finish and after a confirmation, and what the apply wrote is the
 * one counted at its finish. Reading it counts no items.
 */
export interface OrderStockSettlementReadDeps {
  readonly emFactory: () => EntityManager;
  /** Name and SKU per product id, lower case; a product the catalogue no longer has is left out. */
  readonly productNames: (productIds: readonly string[]) => Promise<ReadonlyMap<string, { name: string; sku: string }>>;
  /** SKU per variant id, lower case, of the products given; a variant the catalogue no longer has is left out. */
  readonly variantSkus: (productIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  /** Name per warehouse id, lower case. */
  readonly warehouseNames: () => Promise<ReadonlyMap<string, string>>;
  /** Issue #3964 — whether `orders.stock.consume_on_sent` is on, for the screen to say why nothing moves. */
  readonly consumeOnSent: () => Promise<boolean>;
  /**
   * Issue #3964 — the shop's IANA time zone, in which the screen shows the settlement's moments: a
   * settlement spans every channel, so it is the default store's zone, never one channel's.
   */
  readonly shopTimeZone: () => Promise<string>;
}

interface ItemRow {
  id: string;
  allocation_id: string;
  order_id: string;
  business_id: string | null;
  product_id: string;
  variant_id: string | null;
  warehouse_id: string;
  units: number;
  outcome: StockSettlementItem['outcome'];
  reason: string;
  state: StockSettlementItem['state'];
  confirmed_at: Date | string | null;
}

const iso = (value: Date | string | null | undefined): string | null => (value == null ? null : new Date(value).toISOString());

export class OrderStockSettlementReadService {
  constructor(private readonly deps: OrderStockSettlementReadDeps) {}

  /** The open settlement, else the newest; `null` when there has never been one. */
  async current(): Promise<StockSettlement | null> {
    const em = this.deps.emFactory();
    const settlement =
      (await em.findOne(OrderStockSettlement, { status: { $in: [...OPEN_STOCK_SETTLEMENT_STATUSES] } }, { refresh: true })) ??
      (await em.find(OrderStockSettlement, {}, { orderBy: { createdAt: 'desc' }, limit: 1, refresh: true }))[0] ??
      null;
    return settlement ? this.describe(em, settlement) : null;
  }

  async byId(settlementId: string): Promise<StockSettlement | null> {
    const em = this.deps.emFactory();
    const settlement = await em.findOne(OrderStockSettlement, { id: settlementId }, { refresh: true });
    return settlement ? this.describe(em, settlement) : null;
  }

  /** A page of the settlement's items in allocation order, and how many the filter matches. */
  async items(
    settlementId: string,
    query: StockSettlementItemsQuery,
    options: { readonly withOrders: boolean },
  ): Promise<{ items: StockSettlementItem[]; total: number; cursor: string | null; hasMore: boolean }> {
    const em = this.deps.emFactory();
    const where = [`i."settlement_id" = ?`];
    const params: unknown[] = [settlementId];
    if (query.outcome) {
      where.push(`i."outcome" = ?`);
      params.push(query.outcome);
    }
    if (query.reason) {
      where.push(`i."reason" = ?`);
      params.push(query.reason);
    }
    if (query.state) {
      where.push(`i."state" = ?`);
      params.push(query.state);
    }
    const [counted] = await em.execute<Array<{ total: number }>>(
      `select count(*)::int as "total" from "order_stock_settlement_items" i where ${where.join(' and ')}`,
      params,
    );
    const after = query.cursor && /^[0-9a-f-]{36}$/i.test(query.cursor) ? query.cursor.toLowerCase() : null;
    const rows = await em.execute<ItemRow[]>(
      `select i."id", i."allocation_id", i."order_id", o."business_id", i."product_id", i."variant_id", i."warehouse_id",
              i."units", i."outcome", i."reason", i."state", i."confirmed_at"
         from "order_stock_settlement_items" i left join "orders" o on o."id" = i."order_id"
        where ${where.join(' and ')} ${after ? `and i."allocation_id" > ?::uuid` : ''}
        order by i."allocation_id" limit ?`,
      [...params, ...(after ? [after] : []), query.limit + 1],
    );
    const page = rows.slice(0, query.limit);
    const products = await this.deps.productNames([...new Set(page.map((row) => row.product_id.toLowerCase()))]);
    const withVariants = page.filter((row) => row.variant_id !== null).map((row) => row.product_id.toLowerCase());
    const variants = withVariants.length > 0 ? await this.deps.variantSkus([...new Set(withVariants)]) : new Map<string, string>();
    const warehouses = page.length > 0 ? await this.deps.warehouseNames() : new Map<string, string>();
    return {
      items: page.map((row) => {
        const product = products.get(row.product_id.toLowerCase());
        return {
          id: row.id,
          allocationId: row.allocation_id,
          order: options.withOrders ? { id: row.order_id, businessId: row.business_id } : null,
          productId: row.product_id,
          productName: product?.name ?? null,
          productSku: product?.sku ?? null,
          variantId: row.variant_id,
          variantSku: row.variant_id === null ? null : (variants.get(row.variant_id.toLowerCase()) ?? null),
          warehouseId: row.warehouse_id,
          warehouseName: warehouses.get(row.warehouse_id.toLowerCase()) ?? null,
          units: Number(row.units),
          outcome: row.outcome,
          reason: row.reason,
          state: row.state,
          confirmedAt: iso(row.confirmed_at),
        };
      }),
      total: Number(counted?.total ?? 0),
      cursor: rows.length > query.limit ? page[page.length - 1]!.allocation_id : null,
      hasMore: rows.length > query.limit,
    };
  }

  private async describe(em: EntityManager, settlement: OrderStockSettlement): Promise<StockSettlement> {
    const totals = settlement.status === 'previewing' ? null : ((settlement.totals ?? null) as OrderStockSettlementTotals | null);
    // Counted once, at the finish; nothing is counted while the apply runs.
    const applied: OrderStockSettlementApplied | null = settlement.status === 'finished' ? (totals?.applied ?? null) : null;
    // A preview finished before 0.119.0 kept no reasons: counted here, once per read, for it alone.
    const reasons = settlement.status === 'previewing' ? [] : (totals?.reasons ?? (totals ? await reasonsOfSettlement(em, settlement.id) : []));
    const productIds = [
      ...new Set([...(totals?.products ?? []).map((p) => p.productId.toLowerCase()), ...Object.keys(applied?.products ?? {})]),
    ];
    const names = await this.deps.productNames(productIds);
    const named = (productId: string) => {
      const found = names.get(productId.toLowerCase());
      return { name: found?.name ?? null, sku: found?.sku ?? null };
    };
    const items = settlement.itemsTotal ?? 0;
    const done = settlement.itemsDone ?? 0;
    const changedSincePreview = settlement.itemsChanged ?? 0;
    const skipped = settlement.itemsSkipped ?? 0;
    return {
      id: settlement.id,
      status: settlement.status,
      asOf: settlement.asOf.toISOString(),
      startedAt: iso(settlement.startedAt),
      finishedAt: iso(settlement.finishedAt),
      digestSentAt: iso(settlement.digestSentAt),
      lastProgressAt: iso(settlement.lastProgressAt),
      consumeOnSent: await this.deps.consumeOnSent(),
      timeZone: await this.deps.shopTimeZone(),
      lastError: settlement.lastError ?? null,
      totals: totals
        ? {
            orders: totals.orders,
            allocations: totals.allocations,
            byOutcome: totals.byOutcome,
            products: totals.products.map((product: SentStockSettlementProduct) => ({ ...product, ...named(product.productId) })),
          }
        : null,
      applied: applied ? appliedOut(applied, named) : null,
      progress: { items, pending: Math.max(items - done - changedSincePreview - skipped, 0), done, changedSincePreview, skipped },
      reasons: reasons.map((row) => ({ reason: row.reason, allocations: Number(row.allocations) })),
    };
  }
}

function appliedOut(
  applied: OrderStockSettlementApplied,
  named: (productId: string) => { name: string | null; sku: string | null },
): StockSettlementApplied {
  const products: StockSettlementProductChange[] = Object.values(applied.products)
    .sort((a, b) => (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0))
    .map((product) => ({ ...product, ...named(product.productId) }));
  return {
    done: applied.done,
    changedSincePreview: applied.changedSincePreview,
    skipped: applied.skipped,
    products,
    deltaByOutcome: applied.deltaByOutcome ?? null,
    differsFromPreview: applied.differsFromPreview ?? null,
  };
}
