import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EventBus } from '@endora-commerce/platform/events';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  seedCartForStubCustomer,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { orderPlacementCommandBus, orderServiceNeighbours } from '../../helpers/orders-neighbour-ports.js';
import { OrderService, type OrderEventBus } from '../../../../packages/modules/orders/dist/backend/services/order-service.js';
import {
  buildDefaultGraph,
  OrderStatusGraph,
} from '../../../../packages/modules/orders/dist/backend/domain/order-status-graph.js';
import { PaymentAdapterRegistry } from '../../../../packages/modules/payment_methods/src/backend/services/payment-adapter-registry.js';
import { builtInPaymentAdapters } from '../../../../packages/modules/payments/src/backend/adapters/built-in-adapters.js';

/**
 * Issue #3976 (review) — the statuses of the payment method are resolved
 * before the order is written.
 *
 * Where a new order starts depends on the payment method alone: its
 * `statusOnPending`, judged against the status graph (read once more past the
 * cache when the cached graph lacks it), and its `statusOnSuccess` for an order
 * with nothing to pay. So both are settled before the placement Command runs;
 * the graph is not read once the Command has begun, not even for a method whose
 * pending status the shop deleted — the case that reads it twice.
 */
describe('placeOrder — the statuses of the payment method are resolved before the order is written (#3976)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedCartForStubCustomer(h.em());
    // The method is pending in a status the shop has deleted (below, from the graph).
    await h.orm.em
      .fork()
      .getConnection()
      .execute(`update "payment_methods" set "status_on_pending" = 'pending' where "id" = ?`, [SEED_PAYMENT_METHOD_ID]);
  });
  afterAll(async () => {
    await h.orm.em
      .fork()
      .getConnection()
      .execute(`update "payment_methods" set "status_on_pending" = 'new' where "id" = ?`, [SEED_PAYMENT_METHOD_ID]);
    await teardownBackendServer(h);
  });

  it('places the order in the initial status without reading the graph once the Command has begun', async () => {
    const seeded = buildDefaultGraph();
    const withoutPending = new OrderStatusGraph(
      seeded.statuses.filter((s) => s.code !== 'pending'),
      seeded.transitions.filter((t) => t.fromStatusCode !== 'pending' && t.toStatusCode !== 'pending'),
    );
    let commandRunning = false;
    const graphReads: Array<{ reload: boolean; commandRunning: boolean }> = [];
    const bus = orderPlacementCommandBus(h);
    const neighbours = orderServiceNeighbours(h.em);
    const methodReads: string[] = [];
    const methodRead = neighbours.paymentMethodRead()!;
    const registry = new PaymentAdapterRegistry();
    for (const adapter of builtInPaymentAdapters()) registry.register(adapter, 'payments');

    const service = new OrderService(h.em, new EventBus() as OrderEventBus, undefined, undefined, undefined, {
      commandBus: {
        run: async (command) => {
          commandRunning = true;
          try {
            return await bus.run(command);
          } finally {
            commandRunning = false;
          }
        },
      },
      neighbours: {
        ...neighbours,
        paymentMethodRead: () =>
          new Proxy(methodRead, {
            get: (target, key) => {
              if (key === 'findById') {
                return async (id: string) => {
                  methodReads.push(id);
                  return target.findById(id);
                };
              }
              const value: unknown = Reflect.get(target, key);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          }),
      },
      resolveTaxRate: async () => 0.23,
      paymentAdapters: () => registry,
      statusGraph: async (options?: { reload?: boolean }) => {
        graphReads.push({ reload: options?.reload === true, commandRunning });
        return withoutPending;
      },
    });

    const order = await service.placeOrder(
      { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID },
      {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
    );

    expect(order.status).toBe('new');
    // The deleted pending status was looked for past the cache — before the Command ran.
    expect(graphReads.some((read) => read.reload)).toBe(true);
    expect(graphReads.filter((read) => read.commandRunning)).toEqual([]);
    // The method those statuses came from is the one the order records: read once.
    expect(methodReads.filter((id) => id === SEED_PAYMENT_METHOD_ID)).toHaveLength(1);
    expect(order.paymentMethodId).toBe(SEED_PAYMENT_METHOD_ID);
  });
});
