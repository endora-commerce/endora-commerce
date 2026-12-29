import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OrderReadPort, OrderSentQuantities, OrderSentQuantityEntry } from '@endora-commerce/contracts';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { OTHER_TEST_ORGANIZATION_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedCrmOrder } from '../../helpers/seed-crm.js';
import { OrderItem } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';

/**
 * Issue #3841 — `orderReadPort.sumSentQuantities`, resolved from the composed container the way
 * `inventory` resolves it: of these reserved pieces, how many are of a line whose order has left
 * the seller (`shipment_sent`, `completed`). Only sums come back.
 */
describe('orders — orderReadPort.sumSentQuantities (issue #3841)', () => {
  let h: BackendServerHandle;
  const port = () => h.container.resolve<OrderReadPort>('orderReadPort');
  const asSystem = <T>(fn: () => Promise<T>) => enterSystemScope('test: sent pieces among the reservations', fn);
  const asOrganization = <T>(organizationId: string, fn: () => Promise<T>) =>
    runWithTenantContext({ mode: 'single-org', organizationId, actor: { kind: 'customer', id: randomUUID() } }, fn);
  const WAREHOUSE = randomUUID();
  const VARIANT = randomUUID();

  async function line(status: string, options: { organizationId?: string; variantId?: string } = {}): Promise<{ orderId: string; itemId: string }> {
    const em = h.em().fork();
    const order = await seedCrmOrder(em, { status, organizationId: options.organizationId ?? TEST_ORGANIZATION_ID });
    const item = em.create(OrderItem, {
      orderId: order.id,
      productId: SEED_PRODUCT_101_ID,
      ...(options.variantId ? { variantId: options.variantId } : {}),
      productSnapshot: { sku: 'SEED-101', name: 'Seed 101', primaryAssetUrl: null },
      quantity: 5,
      unitPrice: '10.0000',
      taxRate: '0.2300',
      lineTotal: '50.00',
    });
    await em.persist(item).flush();
    return { orderId: order.id, itemId: item.id };
  }
  const entry = (orderItemId: string, quantity: number, key: string | null): OrderSentQuantityEntry => ({
    orderItemId,
    quantity,
    warehouseId: WAREHOUSE,
    key,
  });
  const sorted = (answer: OrderSentQuantities) => ({
    byKey: [...answer.byKey].sort((a, b) => a.key.localeCompare(b.key)),
    byLine: [...answer.byLine].sort((a, b) => String(a.variantId).localeCompare(String(b.variantId))),
  });

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('sums the pieces of sent and completed orders per key, and leaves out every other status', async () => {
    const fresh = await line('new');
    const processing = await line('processing');
    const sent = await line('shipment_sent');
    const completed = await line('completed');
    const cancelled = await line('cancelled');

    const answer = await asSystem(() =>
      port().sumSentQuantities([
        entry(fresh.itemId, 1, 'a'),
        entry(processing.itemId, 2, 'a'),
        entry(sent.itemId, 3, 'a'),
        entry(completed.itemId, 4, 'a'),
        entry(completed.itemId, 1, 'b'),
        entry(cancelled.itemId, 6, 'b'),
      ]),
    );
    expect(sorted(answer)).toEqual({ byKey: [{ key: 'a', quantity: 7 }, { key: 'b', quantity: 1 }], byLine: [] });
  });

  it("sums an entry with no key by its line's product and variant, in its warehouse", async () => {
    const plain = await line('shipment_sent');
    const variant = await line('completed', { variantId: VARIANT });
    const other = await line('shipment_sent', { variantId: VARIANT });
    const answer = await asSystem(() =>
      port().sumSentQuantities([entry(plain.itemId, 2, null), entry(variant.itemId, 3, null), entry(other.itemId, 1, null)]),
    );
    expect(sorted(answer)).toEqual({
      byKey: [],
      byLine: [
        { productId: SEED_PRODUCT_101_ID, variantId: VARIANT, warehouseId: WAREHOUSE, quantity: 4 },
        { productId: SEED_PRODUCT_101_ID, variantId: null, warehouseId: WAREHOUSE, quantity: 2 },
      ].sort((a, b) => String(a.variantId).localeCompare(String(b.variantId))),
    });
  });

  it('answers sums only: no order id and no line id leaves orders', async () => {
    const sent = await line('shipment_sent');
    const answer = await asSystem(() => port().sumSentQuantities([entry(sent.itemId, 2, 'k'), entry(sent.itemId, 1, null)]));
    const text = JSON.stringify(answer);
    expect(text).not.toContain(sent.itemId);
    expect(text).not.toContain(sent.orderId);
  });

  it('leaves out an unknown or malformed line, and a quantity that is not a positive integer', async () => {
    const sent = await line('shipment_sent');
    const answer = await asSystem(() =>
      port().sumSentQuantities([
        entry(randomUUID(), 5, 'k'),
        entry('not-a-uuid', 5, 'k'),
        entry(sent.itemId, 0, 'k'),
        entry(sent.itemId, -2, 'k'),
        entry(sent.itemId, 1.5, 'k'),
        entry(sent.itemId, 2, 'k'),
      ]),
    );
    expect(answer).toEqual({ byKey: [{ key: 'k', quantity: 2 }], byLine: [] });
    expect(await asSystem(() => port().sumSentQuantities([]))).toEqual({ byKey: [], byLine: [] });
  });

  it('reads past the first thousand lines', async () => {
    const sent = await line('shipment_sent');
    const unknown = Array.from({ length: 1200 }, () => entry(randomUUID(), 1, 'k'));
    const answer = await asSystem(() => port().sumSentQuantities([...unknown, entry(sent.itemId, 3, 'k')]));
    expect(answer).toEqual({ byKey: [{ key: 'k', quantity: 3 }], byLine: [] });
  });

  it('sees every organization from the system scope, and only its own from an organization', async () => {
    const mine = await line('shipment_sent');
    const foreign = await line('shipment_sent', { organizationId: OTHER_TEST_ORGANIZATION_ID });
    const entries = [entry(mine.itemId, 2, 'k'), entry(foreign.itemId, 3, 'k')];
    expect(await asSystem(() => port().sumSentQuantities(entries))).toEqual({ byKey: [{ key: 'k', quantity: 5 }], byLine: [] });
    await asOrganization(TEST_ORGANIZATION_ID, async () => {
      expect(await port().sumSentQuantities(entries)).toEqual({ byKey: [{ key: 'k', quantity: 2 }], byLine: [] });
    });
  });
});
