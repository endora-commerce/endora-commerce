import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { BackendServerHandle } from './test-server.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from './seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from './test-actors.js';
import { cartWritePortOf } from './orders-neighbour-ports.js';
import { systemDefaultSalesChannelId } from './sales-channel-fixtures.js';
import { buyerChannelIds, createMinimumProduct, createMinimumVariant, minimumFixtureRun } from './order-minimum-fixture.js';

/**
 * Issue #3898 — the stock of orders sent before their pieces were taken off, built the way an
 * older version left it: a real order placed through the storefront, so that it really holds an
 * allocation, in a warehouse and of a product of its own, whose stock is written in SQL so that no
 * audit entry says it was counted. What the count history says is then written entry by entry.
 *
 * Shared by `integration/inventory/sent-stock-settlement.test.ts` (the classifier) and
 * `integration/orders/stock-settlement-preview.test.ts` (the stored preview).
 */

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const CTX = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };
const PLACEMENT = {
  deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
  billingAddressId: SEED_ADDRESS_BILLING_ID,
  deliveryMethodId: SEED_DELIVERY_METHOD_ID,
  paymentMethodId: SEED_PAYMENT_METHOD_ID,
};

export interface SettlementProduct {
  readonly id: string;
  readonly sku: string;
  readonly variants: readonly string[];
}

export interface StockRow {
  readonly variant_id: string | null;
  readonly warehouse_id: string;
  readonly on_hand: number;
  readonly reserved: number;
}

export interface SentStockFixture {
  sql<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  /** A warehouse that becomes the channel's only candidate. */
  warehouse(): Promise<string>;
  product(variants?: number): Promise<SettlementProduct>;
  /** Writes one row's on hand in SQL, so that no audit entry records a count. */
  setOnHand(productId: string, variantId: string | null, warehouseId: string, onHand: number): Promise<void>;
  /** Places one order of `lines` of `productId` through the storefront; answers its id. */
  place(productId: string, lines: ReadonlyArray<{ variantId: string | null; quantity: number }>): Promise<string>;
  /** The order's lines, as `orders` hands them to `inventory`. */
  items(orderId: string): Promise<Array<{ orderItemId: string; productId: string; variantId: string | null }>>;
  /** Every stock row of the product, product row first. */
  levels(productId: string): Promise<StockRow[]>;
  /** The order's allocations: whether each is still open. */
  allocations(orderId: string): Promise<Array<{ id: string; released: boolean; consumed: boolean }>>;
  /** One audit entry, as a count write of an older version recorded it. */
  audit(entry: { action: string; objectType: string; objectId: string; stateAfter?: Record<string, unknown> | null; actedAt: Date }): Promise<string>;
  /** One completed stock synchronisation of the warehouse. */
  run(warehouseId: string, at: { snapshotAt: Date; completedAt: Date; sourceSystem?: string }): Promise<void>;
  /** The source system's synchronisations cover the warehouse, and the order holds its `synced` reference. */
  confirmedBy(orderId: string, system: string, warehouseId: string): Promise<void>;
  /** When stock files began to leave an audit entry here. */
  auditFloor(): Promise<Date>;
}

export async function sentStockFixture(h: BackendServerHandle): Promise<SentStockFixture> {
  const run = minimumFixtureRun();
  let seq = 0;
  const channelId = await systemDefaultSalesChannelId(h.em());
  const channels = await buyerChannelIds(h.em());

  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(text, params)) as T[];

  // The audit floor is when the floor migration ran here: in a test database, as the template was
  // built, minutes before an order a case sends "an hour ago". A shop's floor is months old, as it
  // is set here — it reads only for these rules and the migration that ran long before.
  await sql(
    `update "mikro_orm_migrations" set "executed_at" = least("executed_at", now() - interval '30 days')
      where "name" = 'Migration20260818T081243InventoryStockAllocationOrderItemFk'`,
  );

  return {
    sql,
    async warehouse() {
      const id = randomUUID();
      const code = `ss-${run}-${randomUUID().slice(0, 6)}`;
      await sql(
        `insert into "warehouses" ("id", "name", "code", "active", "created_at", "updated_at") values (?, ?, ?, true, now(), now())`,
        [id, `Settlement ${code}`, code],
      );
      await sql(`delete from "warehouse_channel_assignments" where "sales_channel_id" = ?`, [channelId]);
      await sql(
        `insert into "warehouse_channel_assignments" ("id", "warehouse_id", "sales_channel_id", "is_default", "sort_order", "created_at")
         values (gen_random_uuid(), ?, ?, true, 0, now())`,
        [id, channelId],
      );
      return id;
    },
    async product(variants = 0) {
      seq += 1;
      const sku = `SS-${run}-${seq}`;
      const { id } = await createMinimumProduct(h.em(), {
        sku,
        nameEn: `Settled ${run} ${seq}`,
        namePl: `Rozliczony ${run} ${seq}`,
        type: variants > 0 ? 'configurable' : 'simple',
        channelIds: channels,
      });
      const ids: string[] = [];
      for (let n = 0; n < variants; n += 1) ids.push(await createMinimumVariant(h.em(), id, `${sku}-V${n}`));
      return { id, sku, variants: ids };
    },
    async setOnHand(productId, variantId, warehouseId, onHand) {
      const updated = await sql<{ id: string }>(
        `update "stock_levels" set "on_hand" = ?
          where "product_id" = ? and "variant_id" is not distinct from ? and "warehouse_id" = ? returning "id"`,
        [onHand, productId, variantId, warehouseId],
      );
      if (updated.length > 0) return;
      await sql(
        `insert into "stock_levels" ("id", "product_id", "variant_id", "warehouse_id", "on_hand", "reserved", "created_at", "updated_at")
         values (gen_random_uuid(), ?, ?, ?, ?, 0, now(), now())`,
        [productId, variantId, warehouseId, onHand],
      );
    },
    async place(productId, lines) {
      await cartWritePortOf(h).replaceItemsForCustomer(
        { ...CTX, salesChannelId: channelId },
        lines.map((line) => ({
          productId,
          ...(line.variantId ? { variantId: line.variantId } : {}),
          quantity: line.quantity,
          unitPrice: '10.00',
          currency: 'PLN',
        })),
      );
      const placed = await h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: CUSTOMER, payload: PLACEMENT });
      expect(placed.statusCode, placed.body).toBe(201);
      return (placed.json() as { data: { id: string } }).data.id;
    },
    async items(orderId) {
      const rows = await sql<{ id: string; product_id: string; variant_id: string | null }>(
        `select "id", "product_id", "variant_id" from "order_items" where "order_id" = ? order by "id"`,
        [orderId],
      );
      return rows.map((row) => ({ orderItemId: row.id, productId: row.product_id, variantId: row.variant_id }));
    },
    levels(productId) {
      return sql<StockRow>(
        `select "variant_id", "warehouse_id", "on_hand", "reserved" from "stock_levels"
          where "product_id" = ? order by "warehouse_id", "variant_id" nulls first`,
        [productId],
      );
    },
    allocations(orderId) {
      return sql<{ id: string; released: boolean; consumed: boolean }>(
        `select a."id", (a."released_at" is not null) as "released", (a."consumed_at" is not null) as "consumed"
           from "stock_allocations" a join "order_items" oi on oi."id" = a."order_item_id"
          where oi."order_id" = ? order by a."id"`,
        [orderId],
      );
    },
    async audit(entry) {
      const id = randomUUID();
      await sql(
        `insert into "audit_log_entries" ("id", "acted_at", "action", "object_type", "object_id", "state_after")
         values (?, ?, ?, ?, ?, ?)`,
        [id, entry.actedAt, entry.action, entry.objectType, entry.objectId, entry.stateAfter == null ? null : JSON.stringify(entry.stateAfter)],
      );
      return id;
    },
    async run(warehouseId, at) {
      await sql(
        `insert into "stock_syncs" ("id", "warehouse_id", "status", "snapshot_at", "source_system", "started_at", "expires_at", "finished_at", "completed_at")
         values (gen_random_uuid(), ?, 'completed', ?, ?, ?, ?, ?, ?)`,
        [warehouseId, at.snapshotAt, at.sourceSystem ?? null, at.snapshotAt, at.completedAt, at.completedAt, at.completedAt],
      );
    },
    async confirmedBy(orderId, system, warehouseId) {
      await sql(
        `insert into "stock_sync_sources" ("source_system", "warehouse_id", "first_completed_at", "last_completed_at")
         values (?, ?, now(), now()) on conflict do nothing`,
        [system, warehouseId],
      );
      await sql(
        `insert into "order_external_references" ("id", "organization_id", "order_id", "system", "reference", "state", "created_at", "updated_at")
         values (gen_random_uuid(), ?, ?, ?, ?, 'synced', now(), now())`,
        [TEST_ORGANIZATION_ID, orderId, system, `ERP-${orderId.slice(0, 8)}`],
      );
    },
    async auditFloor() {
      const [row] = await sql<{ executed_at: Date }>(
        `select min("executed_at") as "executed_at" from "mikro_orm_migrations"
          where "name" = 'Migration20260818T081243InventoryStockAllocationOrderItemFk'`,
      );
      return new Date(row!.executed_at);
    },
  };
}
