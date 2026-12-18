import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { insertRows } from './sql-rows.js';

/**
 * Insert a bare `orders` row and answer its id — for a test that needs a row
 * another table can reference and nothing an order is otherwise for.
 *
 * Issue #2695: `return_cases.order_id` references `orders(id)`, checked at
 * once, so a return case a test writes against a platform order needs a real
 * one. Every column the row needs is filled with a placeholder; `over` sets
 * any of them.
 */
export async function insertOrderRow(em: EntityManager, over: Record<string, unknown> = {}): Promise<string> {
  const id = (over['id'] as string | undefined) ?? randomUUID();
  await insertRows(em, 'orders', {
    id,
    organization_id: randomUUID(),
    placed_by_customer_account_id: randomUUID(),
    sales_channel_id: randomUUID(),
    delivery_address: {},
    billing_address: {},
    delivery_method_id: randomUUID(),
    delivery_method_snapshot: {},
    payment_method_id: randomUUID(),
    payment_method_snapshot: {},
    subtotal: 0,
    tax_total: 0,
    delivery_total: 0,
    total: 0,
    currency: 'PLN',
    placed_at: new Date(),
    created_at: new Date(),
    updated_at: new Date(),
    business_id: `T-${id}`,
    ...over,
  });
  return id;
}

/**
 * Insert a bare `order_items` row and answer its id — for a test that needs an
 * order line another table can reference and nothing the line is otherwise for.
 *
 * Issue #2702: `return_case_items.order_item_id` references `order_items(id)`,
 * checked at once, so a return line a test writes against a platform order
 * line needs a real one. Without an `order_id` in `over`, a bare order is
 * inserted for it; `over` sets any column.
 */
export async function insertOrderItemRow(em: EntityManager, over: Record<string, unknown> = {}): Promise<string> {
  const id = 'id' in over ? String(over['id']) : randomUUID();
  const orderId = 'order_id' in over ? over['order_id'] : await insertOrderRow(em);
  await insertRows(em, 'order_items', {
    id,
    order_id: orderId,
    product_id: randomUUID(),
    product_snapshot: { sku: 'T-2702', name: 'Item', primaryAssetUrl: null },
    quantity: 1,
    unit_price: 0,
    tax_rate: 0,
    line_total: 0,
    created_at: new Date(),
    ...over,
  });
  return id;
}
