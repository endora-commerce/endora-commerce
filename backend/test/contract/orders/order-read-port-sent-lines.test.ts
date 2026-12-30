import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OrderReadPort, OrderSentLine } from '@endora-commerce/contracts';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { OTHER_TEST_ORGANIZATION_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedCrmOrder } from '../../helpers/seed-crm.js';
import { OrderItem } from '../../helpers/package-entities.js';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';

/**
 * Issue #3841 — `orderReadPort.listSentLines`, resolved from the composed container the way
 * `inventory` resolves it: the lines of these products whose order has left the seller
 * (`shipment_sent`, `completed`). `inventory` reads the open stock allocations of those lines
 * itself; the line ids stay inside the server, and its contract test holds that no HTTP answer
 * carries them (`backend/test/contract/inventory/admin-stock.test.ts`).
 */
describe('orders — orderReadPort.listSentLines (issue #3841)', () => {
  let h: BackendServerHandle;
  const port = () => h.container.resolve<OrderReadPort>('orderReadPort');
  const asSystem = <T>(fn: () => Promise<T>) => enterSystemScope('test: sent lines of products', fn);
  const asOrganization = <T>(organizationId: string, fn: () => Promise<T>) =>
    runWithTenantContext({ mode: 'single-org', organizationId, actor: { kind: 'admin', id: randomUUID() } }, fn);
  const asCustomer = <T>(organizationId: string, fn: () => Promise<T>) =>
    runWithTenantContext({ mode: 'single-org', organizationId, customerAccountId: randomUUID(), actor: { kind: 'customer', id: randomUUID() } }, fn);
  const PRODUCT = randomUUID();
  const OTHER_PRODUCT = randomUUID();
  const VARIANT = randomUUID();

  async function line(
    status: string,
    options: { organizationId?: string; productId?: string; variantId?: string } = {},
  ): Promise<{ orderId: string; itemId: string }> {
    const em = h.em().fork();
    const order = await seedCrmOrder(em, { status, organizationId: options.organizationId ?? TEST_ORGANIZATION_ID });
    const item = em.create(OrderItem, {
      orderId: order.id,
      productId: options.productId ?? PRODUCT,
      ...(options.variantId ? { variantId: options.variantId } : {}),
      productSnapshot: { sku: 'SENT', name: 'Sent', primaryAssetUrl: null },
      quantity: 5,
      unitPrice: '10.0000',
      taxRate: '0.2300',
      lineTotal: '50.00',
    });
    await em.persist(item).flush();
    return { orderId: order.id, itemId: item.id };
  }
  const sorted = (lines: OrderSentLine[]) => [...lines].sort((a, b) => a.orderItemId.localeCompare(b.orderItemId));

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('answers the lines of sent and completed orders of the products, with product and variant, and no other status', async () => {
    await line('new');
    await line('processing');
    const sent = await line('shipment_sent');
    const completed = await line('completed', { variantId: VARIANT });
    await line('cancelled');
    const elsewhere = await line('shipment_sent', { productId: OTHER_PRODUCT });

    expect(sorted(await asSystem(() => port().listSentLines([PRODUCT])))).toEqual(
      sorted([
        { orderItemId: sent.itemId, productId: PRODUCT, variantId: null },
        { orderItemId: completed.itemId, productId: PRODUCT, variantId: VARIANT },
      ]),
    );
    const both = await asSystem(() => port().listSentLines([PRODUCT, OTHER_PRODUCT.toUpperCase(), 'not-a-uuid']));
    expect(both.map((l) => l.orderItemId)).toContain(elsewhere.itemId);
    expect(both).toHaveLength(3);
    expect(await asSystem(() => port().listSentLines([]))).toEqual([]);
    expect(await asSystem(() => port().listSentLines(['not-a-uuid']))).toEqual([]);
  });

  it('sees every organization from the system scope, only its own from an organization, and nothing for a customer', async () => {
    const product = randomUUID();
    const mine = await line('shipment_sent', { productId: product });
    const foreign = await line('shipment_sent', { productId: product, organizationId: OTHER_TEST_ORGANIZATION_ID });
    expect((await asSystem(() => port().listSentLines([product]))).map((l) => l.orderItemId).sort()).toEqual(
      [mine.itemId, foreign.itemId].sort(),
    );
    expect((await asOrganization(TEST_ORGANIZATION_ID, () => port().listSentLines([product]))).map((l) => l.orderItemId)).toEqual([
      mine.itemId,
    ]);
    expect(await asCustomer(TEST_ORGANIZATION_ID, () => port().listSentLines([product]))).toEqual([]);
  });
});
