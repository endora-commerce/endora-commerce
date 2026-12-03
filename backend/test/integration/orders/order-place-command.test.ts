import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  defineModuleErrorCodes,
  ORDER_HOOKABLE_ACTIONS,
  toHookableActionDeclaration,
  type OrderPlaceHookData,
  type OrderPlaceOrigin,
  type OrderPlaceOutbox,
} from '@endora-commerce/contracts';
import { CommandBus, CommandHookRefusal } from '@endora-commerce/platform/commands';
import {
  PostgresOutboxStore,
  resolveTenantContext,
  runCommandOutboxDrainTick,
} from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { getTenantContext, withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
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
  topUpStock,
} from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { promotionServiceFor } from '../../helpers/promotion-service.js';
import { orderServiceNeighbours } from '../../helpers/orders-neighbour-ports.js';
import { Cart, Order } from '../../helpers/package-entities.js';
import type { PromotionUsageFinalizer } from '@endora-commerce/mod-promotions/ports';
import { OrderService, type OrderEventBus } from '../../../../packages/modules/orders/dist/backend/services/order-service.js';
import { PaymentAdapterRegistry } from '../../../../packages/modules/payment_methods/src/backend/services/payment-adapter-registry.js';
import { EnumOrderStatusRegistry } from '../../../../packages/modules/payment_methods/src/backend/services/order-status-registry.port.js';
import { builtInPaymentAdapters } from '../../../../packages/modules/payments/src/backend/adapters/built-in-adapters.js';

/**
 * Issue #1887 (`specs/186-aggregate-ports/` T099) — the placement is one
 * Command, `order.place`, measured against PostgreSQL.
 *
 * A probe hook module (`order_probe`) takes part through the ref `orders`
 * publishes, `ORDER_HOOKABLE_ACTIONS.place`, on a bus composed over this
 * harness's ORM and audit log with a registry sealed the way composition seals
 * one — the `beforeCommit` hook records what it was handed and refuses when
 * the case asks it to, the `afterCommit` handler records the row it was
 * delivered. The placement runs the real pipeline with a 10 % automatic
 * promotion and the real usage finalizer, so its usage row is written on the
 * transaction the hook runs in:
 *
 *  - a refusal rolls back the order, the stock reservation, the usage row,
 *    the cart's completion, the entry and the outbox row — and the caller gets
 *    the hook's own status and code;
 *  - a placement that commits announces `order.created.v1` and
 *    `promotion.used.v1` after the commit (the order is readable from another
 *    connection when they arrive);
 *  - an `afterCommit` handler on `order.place` is delivered one row per
 *    placement, for each of the four origins, ids only;
 *  - the origin is the ambient actor's: the buyer's own context is
 *    `storefront`, a `system` actor and a worker acting for an administrator
 *    (`withSystemScopeActingFor`) are `integration`, recorded as `order.place`.
 *
 * Credit reservation is not exercised here: the seeded payment method is a
 * bank transfer, which reserves no credit. `place-order-payment-apply-port.test.ts`
 * holds that the reservation is written on the placement's transaction, which
 * is the Command's.
 */

const PROBE = 'order_probe';
const PROBE_CODES = defineModuleErrorCodes(['ORDER_PROBE_REFUSED']);
const log = { info: () => undefined, warn: () => undefined, error: () => undefined };

describe('order.place — hooks, rollback and announcements on the placement transaction (#1887)', () => {
  let h: BackendServerHandle;
  let promotionId: string;
  let service: OrderService;
  let registry: ReturnType<typeof sealedCommandHookRegistry>;
  let vetoNext = false;
  const handed: OrderPlaceHookData[] = [];
  const delivered: Array<{ data: OrderPlaceOutbox; organizationId: string | null }> = [];
  const announced: Array<{ name: string; orderId: string; committed: Promise<boolean> }> = [];

  const sql = async <T extends object>(query: string, params: unknown[] = []): Promise<T[]> =>
    h.orm.em.fork().getConnection().execute<T[]>(query, params);
  const count = async (query: string, params: unknown[] = []): Promise<number> =>
    Number((await sql<{ n: string }>(query, params))[0]!.n);

  /** Read on a connection of its own: what is committed, not what an identity map holds. */
  const orderCommitted = async (orderId: string): Promise<boolean> =>
    (await count(`select count(*)::text as n from "orders" where "id" = ?`, [orderId])) === 1;

  const placeOrder = (origin: OrderPlaceOrigin) =>
    service.placeOrder(
      {
        customerAccountId: TEST_CUSTOMER_ID,
        organizationId: TEST_ORGANIZATION_ID,
        ...(origin === 'on_behalf' ? { impersonatorAdminUserId: TEST_ADMIN_ID } : {}),
      },
      {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
      origin === 'api_key' ? { apiKeyId: '00000000-0000-4000-8000-000000001887' } : undefined,
    );

  /** The buyer's own request context — the actor a storefront placement runs under. */
  const buyerContext = (impersonatorAdminUserId?: string) =>
    resolveTenantContext({
      kind: 'customer',
      customerAccountId: TEST_CUSTOMER_ID,
      organizationId: TEST_ORGANIZATION_ID,
      ...(impersonatorAdminUserId ? { impersonatorAdminUserId } : {}),
    });

  /**
   * Each origin under the actor it has in a composed platform: the buyer's own
   * context, the buyer's context an administrator impersonates, the API key's
   * intake (system-scoped here), and a `system` actor for an integration.
   */
  const place = (origin: OrderPlaceOrigin) =>
    origin === 'storefront'
      ? runWithTenantContext(buyerContext(), () => placeOrder(origin))
      : origin === 'on_behalf'
        ? runWithTenantContext(buyerContext(TEST_ADMIN_ID), () => placeOrder(origin))
        : withSystemScope(`test: #1887 ${origin} placement`, () => placeOrder(origin));

  beforeAll(async () => {
    h = await setupBackendServer();
    await topUpStock(h.em(), [SEED_PRODUCT_101_ID]);
    const promo = await promotionServiceFor(h).upsert({
      name: 'Auto 10% off (1887)',
      action: { type: 'percentage_off_cart', percent: 10 },
      rule: { kind: 'all' },
    });
    promotionId = promo.id;

    registry = sealedCommandHookRegistry({
      hookableActions: [{ moduleId: 'orders', ...toHookableActionDeclaration(ORDER_HOOKABLE_ACTIONS.place) }],
      moduleDependencies: { orders: [], [PROBE]: ['orders'] },
      hooks: [
        {
          moduleId: PROBE,
          entries: [
            {
              id: 'see-placement',
              on: ORDER_HOOKABLE_ACTIONS.place,
              phase: 'beforeCommit',
              handler: async (ctx) => {
                handed.push(ctx.data);
                if (vetoNext) {
                  throw new CommandHookRefusal(409, PROBE_CODES.ORDER_PROBE_REFUSED, 'The probe refused this order.');
                }
              },
            },
            {
              id: 'deliver-placement',
              on: ORDER_HOOKABLE_ACTIONS.place,
              phase: 'afterCommit',
              handler: async (ctx) => {
                delivered.push({ data: ctx.data, organizationId: getTenantContext()?.organizationId ?? null });
              },
            },
          ],
        },
      ],
    });
    const bus = new CommandBus(h.orm, h.auditLogService, h.eventBus, { hooks: registry });
    const events = new EventBus() as OrderEventBus;
    for (const name of ['order.created.v1', 'promotion.used.v1'] as const) {
      events.on(name, (payload) => {
        const orderId = (payload as { orderId: string }).orderId;
        announced.push({ name, orderId, committed: orderCommitted(orderId) });
      });
    }
    const payments = new PaymentAdapterRegistry();
    for (const adapter of builtInPaymentAdapters()) payments.register(adapter, 'payments');
    service = new OrderService(h.em, events, undefined, undefined, undefined, {
      commandBus: {
        run: (command) =>
          getTenantContext() ? bus.run(command) : withSystemScope('test: #1887 placement command', () => bus.run(command)),
      },
      neighbours: orderServiceNeighbours(h.em),
      resolveTaxRate: async () => 0.23,
      paymentAdapters: () => payments,
      orderStatusRegistry: () => new EnumOrderStatusRegistry(),
      promotion: promotionServiceFor(h),
      promotionUsageFinalizer: h.container.resolve<PromotionUsageFinalizer>('promotionUsageFinalizer'),
    });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  beforeEach(async () => {
    vetoNext = false;
    handed.length = 0;
    delivered.length = 0;
    announced.length = 0;
    await seedCartForStubCustomer(h.em());
  });

  const reserved = async (): Promise<number> =>
    count(`select coalesce(sum("reserved"), 0)::text as n from "stock_levels" where "product_id" = ?`, [
      SEED_PRODUCT_101_ID,
    ]);
  const activeCart = () =>
    h.orm.em.fork().findOneOrFail(Cart, { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID, status: 'active' });

  it('a beforeCommit refusal rolls back the order, stock, usage row, cart completion, entry and outbox row', async () => {
    const reservedBefore = await reserved();
    const allocationsBefore = await count(`select count(*)::text as n from "stock_allocations"`);
    const cartBefore = await activeCart();
    vetoNext = true;

    await expect(place('storefront')).rejects.toMatchObject({ statusCode: 409, code: 'ORDER_PROBE_REFUSED' });

    // The hook ran last: it was handed the order and the promotion whose usage
    // row the transaction already held.
    expect(handed).toHaveLength(1);
    const orderId = handed[0]!.orderId;
    expect(handed[0]).toMatchObject({
      origin: 'storefront',
      organizationId: TEST_ORGANIZATION_ID,
      currency: 'PLN',
      appliedPromotions: [{ promotionId, couponId: null }],
    });

    expect(await orderCommitted(orderId)).toBe(false);
    expect(await count(`select count(*)::text as n from "order_items" where "order_id" = ?`, [orderId])).toBe(0);
    expect(await count(`select count(*)::text as n from "promotion_usages" where "order_id" = ?`, [orderId])).toBe(0);
    expect(await reserved()).toBe(reservedBefore);
    expect(await count(`select count(*)::text as n from "stock_allocations"`)).toBe(allocationsBefore);
    expect(await count(`select count(*)::text as n from "payments" where "order_id" = ?`, [orderId])).toBe(0);
    const cartAfter = await activeCart();
    expect(cartAfter.id).toBe(cartBefore.id);
    expect(cartAfter.completedOrderId ?? null).toBeNull();
    expect(await h.orm.em.fork().count(AuditLogEntry, { objectId: orderId })).toBe(0);
    expect(await count(`select count(*)::text as n from "command_outbox" where "object_id" = ?`, [orderId])).toBe(0);
    // Nothing was announced for an order that never committed.
    expect(announced).toEqual([]);
  });

  it('a placement that commits writes its usage row and stock, and announces order.created.v1 and promotion.used.v1 after the commit', async () => {
    const reservedBefore = await reserved();
    const order = await place('storefront');

    expect(await count(`select count(*)::text as n from "promotion_usages" where "order_id" = ?`, [order.id])).toBe(1);
    expect(await reserved()).toBeGreaterThan(reservedBefore);
    const completed = await h.orm.em.fork().findOneOrFail(Cart, { completedOrderId: order.id });
    expect(completed.status).toBe('completed');
    expect(
      (await h.orm.em.fork().find(AuditLogEntry, { objectId: order.id, action: { $like: 'order.place%' } })).map(
        (entry) => entry.action,
      ),
    ).toEqual(['order.place']);

    expect(announced.map(({ name, orderId }) => [name, orderId])).toEqual([
      ['order.created.v1', order.id],
      ['promotion.used.v1', order.id],
    ]);
    // Each was emitted when another connection could already read the order.
    for (const { committed } of announced) expect(await committed).toBe(true);
  });

  it.each(['storefront', 'on_behalf', 'api_key', 'integration'] as const)(
    'delivers a %s placement to an afterCommit handler on order.place, ids only, pinned to the Organization',
    async (origin) => {
      const order = await place(origin);
      const rows = await sql<{ action: string; hook_module: string; status: string }>(
        `select "action", "hook_module", "status" from "command_outbox" where "object_id" = ?`,
        [order.id],
      );
      expect(rows).toEqual([{ action: 'order.place', hook_module: PROBE, status: 'pending' }]);

      await runCommandOutboxDrainTick({ store: new PostgresOutboxStore(() => h.orm.em.fork()), handlers: registry, log });

      const mine = delivered.filter((row) => row.data.orderId === order.id);
      expect(mine).toEqual([
        {
          data: {
            origin,
            orderId: order.id,
            organizationId: TEST_ORGANIZATION_ID,
            salesChannelId: order.salesChannelId,
            promotionIds: [promotionId],
            couponIds: [null],
          },
          organizationId: TEST_ORGANIZATION_ID,
        },
      ]);
      const stored = await h.orm.em.fork().findOneOrFail(Order, { id: order.id });
      expect(stored.id).toBe(order.id);
    },
  );

  const placementActions = async (orderId: string) =>
    (await h.orm.em.fork().find(AuditLogEntry, { objectId: orderId, action: { $like: 'order.place%' } })).map(
      (entry) => ({ action: entry.action, actorAdminUserId: entry.actorAdminUserId ?? null }),
    );

  it("a placement under the buyer's own actor is a storefront order", async () => {
    const order = await place('storefront');
    expect(handed.map((data) => data.origin)).toEqual(['storefront']);
    expect(await placementActions(order.id)).toEqual([{ action: 'order.place', actorAdminUserId: null }]);
  });

  it('an impersonated session placing with a bare order context (one-click\'s shape) is an on_behalf order', async () => {
    // quick_order's one-click builds `{ customerAccountId, organizationId }` and
    // drops the impersonator; the ambient context still carries the
    // impersonation, and the origin is read off it (review of #2165).
    const order = await runWithTenantContext(buyerContext(TEST_ADMIN_ID), () => placeOrder('storefront'));
    expect(handed.map((data) => data.origin)).toEqual(['on_behalf']);
    expect((await placementActions(order.id)).map((entry) => entry.action)).toEqual(['order.place_on_behalf']);
  });

  it('a placement under a system actor is an integration order, recorded as order.place', async () => {
    const order = await withSystemScope('test: #1887 system placement', () => placeOrder('storefront'));
    expect(handed.map((data) => data.origin)).toEqual(['integration']);
    expect(await placementActions(order.id)).toEqual([{ action: 'order.place', actorAdminUserId: null }]);
  });

  it('a worker acting for an administrator, with no impersonation, places an integration order', async () => {
    const order = await withSystemScopeActingFor(TEST_ADMIN_ID, 'test: #1887 queued placement', () =>
      placeOrder('storefront'),
    );
    expect(handed.map((data) => data.origin)).toEqual(['integration']);
    expect(await placementActions(order.id)).toEqual([{ action: 'order.place', actorAdminUserId: TEST_ADMIN_ID }]);
  });
});
