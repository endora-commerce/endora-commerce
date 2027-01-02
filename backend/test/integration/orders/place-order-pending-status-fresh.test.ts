import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
 * Issue #3976 (review) — the status a new order starts in.
 *
 * 1. The pending status is read again when the order is written, so a status
 *    deleted meanwhile is not used: the graph a process keeps says nothing of
 *    a delete made by another, and an order placed in a deleted status cannot
 *    be moved afterwards. It starts in `new` instead, as for any pending status
 *    the graph lacks.
 * 2. A delete and a placement at the same moment cannot both win: the placement
 *    holds the status it writes against a delete until it commits, and the
 *    delete holds the status before it counts the orders in it.
 * 3. A method saved earlier with a final pending status (the save refuses one
 *    now) does not place orders straight into it, past the transitions that
 *    move stock and credit: the order starts in `new`.
 */
describe('placeOrder — the pending status when the order is written (#3976)', () => {
  let h: BackendServerHandle;
  const admin = { b2b_session: 'stub-admin-session' };
  const created: string[] = [];

  const db = () => h.orm.em.fork().getConnection();

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 60_000);

  beforeEach(async () => {
    await seedCartForStubCustomer(h.em());
  });

  afterAll(async () => {
    if (h) {
      await db().execute(`update "payment_methods" set "status_on_pending" = 'new' where "id" = ?`, [
        SEED_PAYMENT_METHOD_ID,
      ]);
      if (created.length > 0) {
        const codes = `{${created.join(',')}}`;
        await db().execute(`update "orders" set "status" = 'new' where "status" = any(?::text[])`, [codes]);
        await db().execute(
          `delete from "order_status_transitions" where "from_status_code" = any(?::text[]) or "to_status_code" = any(?::text[])`,
          [codes, codes],
        );
        await db().execute(`delete from "order_statuses" where "code" = any(?::text[])`, [codes]);
      }
    }
    await teardownBackendServer(h);
  });

  /** A status of the shop's own, in the table, that the seeded method is pending in. */
  async function shopStatusThePaymentMethodIsPendingIn(): Promise<{ code: string; graph: OrderStatusGraph }> {
    const code = `i3976p_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const response = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders/statuses',
      cookies: admin,
      payload: { code, name: { en: 'Issue 3976 pending' }, defaultName: 'Issue 3976 pending' },
    });
    expect(response.statusCode, response.body).toBe(201);
    created.push(code);
    await db().execute(`update "payment_methods" set "status_on_pending" = ? where "id" = ?`, [
      code,
      SEED_PAYMENT_METHOD_ID,
    ]);
    const seeded = buildDefaultGraph();
    // The graph as a process that has not heard of the delete keeps it.
    const graph = new OrderStatusGraph(
      [
        ...seeded.statuses,
        {
          code,
          name: { en: 'Issue 3976 pending' },
          defaultName: 'Issue 3976 pending',
          isInitial: false,
          isTerminal: false,
          isSystem: false,
          weight: 15,
          color: 'neutral',
        },
      ],
      seeded.transitions,
    );
    return { code, graph };
  }

  function serviceWith(graph: OrderStatusGraph): OrderService {
    const registry = new PaymentAdapterRegistry();
    for (const adapter of builtInPaymentAdapters()) registry.register(adapter, 'payments');
    return new OrderService(h.em, new EventBus() as OrderEventBus, undefined, undefined, undefined, {
      commandBus: orderPlacementCommandBus(h),
      neighbours: orderServiceNeighbours(h.em),
      resolveTaxRate: async () => 0.23,
      paymentAdapters: () => registry,
      statusGraph: async () => graph,
    });
  }

  const place = (service: OrderService) =>
    service.placeOrder(
      { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID },
      {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
    );

  async function statusExists(code: string): Promise<boolean> {
    const rows = (await db().execute(`select 1 from "order_statuses" where "code" = ?`, [code])) as unknown[];
    return rows.length > 0;
  }

  /** Whether a statement of this database is waiting for a row lock right now. */
  async function someoneWaitsForALock(): Promise<boolean> {
    const rows = (await db().execute(
      `select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    )) as unknown[];
    return rows.length > 0;
  }

  /** Resolves once a statement waits for a lock, or once `settled` says the other side finished. */
  async function untilWaiting(settled: () => boolean): Promise<void> {
    for (let i = 0; i < 100; i += 1) {
      if (settled() || (await someoneWaitsForALock())) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  it('places the order in new when its pending status was deleted after the graph was read', async () => {
    const { code, graph } = await shopStatusThePaymentMethodIsPendingIn();
    const service = serviceWith(graph);
    await db().execute(`delete from "order_statuses" where "code" = ?`, [code]);

    const order = await place(service);

    expect(order.status).toBe('new');
  });

  it('places the order in its pending status while that status is there', async () => {
    const { code, graph } = await shopStatusThePaymentMethodIsPendingIn();

    const order = await place(serviceWith(graph));

    expect(order.status).toBe(code);
  });

  it('a placement that meets a delete not yet committed waits for it, then starts the order in new', async () => {
    const { code, graph } = await shopStatusThePaymentMethodIsPendingIn();
    const service = serviceWith(graph);

    let commitDelete!: () => void;
    const deleteMayCommit = new Promise<void>((resolve) => {
      commitDelete = resolve;
    });
    let deleteHolds!: () => void;
    const deleteHasTheRow = new Promise<void>((resolve) => {
      deleteHolds = resolve;
    });
    // The delete, in its own transaction: the row is gone but not yet committed.
    const deleting = h.orm.em.fork().transactional(async (em) => {
      await em.execute(`select 1 from "order_statuses" where "code" = ? for update`, [code]);
      await em.execute(`delete from "order_statuses" where "code" = ?`, [code]);
      deleteHolds();
      await deleteMayCommit;
    });
    await deleteHasTheRow;

    let placed = false;
    const placing = place(service).finally(() => {
      placed = true;
    });
    await untilWaiting(() => placed);
    commitDelete();
    await deleting;
    const order = await placing;

    expect(await statusExists(code)).toBe(false);
    expect(order.status).toBe('new');
  });

  it('a delete that meets a placement not yet committed waits for it, then refuses: orders are in the status', async () => {
    const { code, graph } = await shopStatusThePaymentMethodIsPendingIn();
    const order = await place(serviceWith(graph));
    expect(order.status).toBe(code);
    // No method names the status any more: only the order holds it.
    await db().execute(`update "payment_methods" set "status_on_pending" = 'new' where "id" = ?`, [
      SEED_PAYMENT_METHOD_ID,
    ]);
    await db().execute(`update "orders" set "status" = 'new' where "id" = ?`, [order.id]);

    let commitPlacement!: () => void;
    const placementMayCommit = new Promise<void>((resolve) => {
      commitPlacement = resolve;
    });
    let placementHolds!: () => void;
    const placementHasTheStatus = new Promise<void>((resolve) => {
      placementHolds = resolve;
    });
    // What a placement writes, in its own transaction: the status held as the
    // placement holds it, and an order in it, not yet committed.
    const placing = h.orm.em.fork().transactional(async (em) => {
      await em.execute(`select 1 from "order_statuses" where "code" = ? for key share`, [code]);
      await em.execute(`update "orders" set "status" = ? where "id" = ?`, [code, order.id]);
      placementHolds();
      await placementMayCommit;
    });
    await placementHasTheStatus;

    let deleted = false;
    const deleting = h.app
      .inject({ method: 'DELETE', url: `/api/v1/admin/orders/statuses/${code}`, cookies: admin })
      .finally(() => {
        deleted = true;
      });
    await untilWaiting(() => deleted);
    commitPlacement();
    await placing;
    const response = await deleting;

    expect(response.statusCode, response.body).toBe(409);
    expect((JSON.parse(response.body) as { error: { code: string } }).error.code).toBe('ORDER_STATUS_IN_USE');
    expect(await statusExists(code)).toBe(true);
  });

  it('places the order in new when the method is pending in a final status saved earlier', async () => {
    await db().execute(`update "payment_methods" set "status_on_pending" = 'completed' where "id" = ?`, [
      SEED_PAYMENT_METHOD_ID,
    ]);

    const order = await place(serviceWith(buildDefaultGraph()));

    expect(order.status).toBe('new');
  });
});
