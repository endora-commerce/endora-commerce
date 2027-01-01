import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ORDER_HOOKABLE_ACTIONS,
  toHookableActionDeclaration,
  type OrderCommandPort,
  type OrderPlaceHookData,
  type OrderPlacementPort,
  type PlaceOrderRequest,
} from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { resolveTenantContext } from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import type { PromotionUsageFinalizer } from '@endora-commerce/mod-promotions/ports';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';
import { Cart, CartItem, CreditLimit, PaymentMethod } from '../../helpers/package-entities.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { promotionServiceFor } from '../../helpers/promotion-service.js';
import { orderServiceNeighbours } from '../../helpers/orders-neighbour-ports.js';
import { OrderService, type OrderEventBus } from '../../../../packages/modules/orders/dist/backend/services/order-service.js';
import { OrderCommandService } from '../../../../packages/modules/orders/dist/backend/services/order-command-port.js';
import { PaymentAdapterRegistry } from '../../../../packages/modules/payment_methods/src/backend/services/payment-adapter-registry.js';
import { EnumOrderStatusRegistry } from '../../../../packages/modules/payment_methods/src/backend/services/order-status-registry.port.js';
import { builtInPaymentAdapters } from '../../../../packages/modules/payments/src/backend/adapters/built-in-adapters.js';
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
import { expectPortParity, observeWrite, type ParityObservation } from '../../helpers/aggregate-port-parity.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { ADMIN, makeAddress, makeOrganization, setSetting } from '../related_payers/fixtures.js';

/**
 * `specs/186-aggregate-ports/` T098 (US11, issue #1887) — `orderCommandPort.place`
 * runs the `order.place` Command the buyer checkout `POST /api/v1/orders` runs.
 *
 * X is the stub customer's Organization; Y a fresh company X may name as its
 * payer (`specs/182-related-payers/`), with a credit limit, so one placement
 * exercises the payer, the stock allocation and the credit reservation at once.
 * The port is called from a worker — `withSystemScope`, no administrator — with
 * `source: 'erp'`, the call D-293.6 describes.
 *
 * - parity with the checkout: the same entry, hooks, outbox rows, and the same
 *   payer, stock, credit and payment effects;
 * - the payer allowed: billed to the payer, the record carries `payer`, one
 *   entry with the `system` actor and `source`;
 * - the payer refused, `related_payers` off, a malformed `source`, an
 *   unclaimed extension: refused, nothing written;
 * - a request refused before the placement (`422 VALIDATION_FAILED`: the
 *   request schema, a malformed `source`) removes the working basket it named,
 *   as a refused placement does;
 * - the origin is the acting party's (issue #1887): a port call with no
 *   administrator — the `system` actor and a `source` — is `integration`, a
 *   call under the buyer's own customer actor is `storefront`; measured on the
 *   hook data of a probe `order.place` hook;
 * - an administrator without an impersonation is refused `403 FORBIDDEN` with
 *   nothing written (issue #2389); one impersonating the buyer places, and the
 *   admin order route is unaffected;
 * - the deprecated `orderPlacementPort.placeOrder` runs the same Command;
 * - the owner off answers 503 `MODULE_DISABLED`.
 */

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const X = TEST_ORGANIZATION_ID;
const BUYER = { customerAccountId: TEST_CUSTOMER_ID, organizationId: X };

describe('orderCommandPort.place — the checkout’s order.place Command (186 US11)', () => {
  let h: BackendServerHandle;
  let port: OrderCommandPort;
  let y: string;
  let yBilling: string;
  let creditMethod: string;

  const sql = <T = Record<string, unknown>>(statement: string, params: unknown[] = []) =>
    h.em().getConnection().execute(statement, params) as Promise<T[]>;
  const count = async (statement: string, params: unknown[] = []): Promise<number> =>
    Number((await sql<{ n: string }>(statement, params))[0]!.n);

  const asWorker = <T>(fn: () => Promise<T>): Promise<T> =>
    withSystemScope('test: an integration places an order', fn);

  /** The checkout body; `over` replaces fields, `undefined` removes one. */
  const body = (over: Partial<Record<keyof PlaceOrderRequest, unknown>> = {}): PlaceOrderRequest => {
    const merged: Record<string, unknown> = {
      deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
      billingAddressId: yBilling,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: creditMethod,
      payerOrganizationId: y,
      ...over,
    };
    for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
    return merged as PlaceOrderRequest;
  };

  async function checkout(request: PlaceOrderRequest): Promise<string> {
    const res = await h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: CUSTOMER, payload: request });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  /** What a placement leaves outside its own row, compared by value between route and port. */
  async function effects(orderId: string) {
    const [order] = await sql<Record<string, unknown>>(
      `select organization_id, payer_organization_id, payer_terms, status, payment_status, subtotal, tax_total, total, currency
         from orders where id = ?`,
      [orderId],
    );
    const allocations = await sql(
      `select i.product_id, a.quantity, a.is_backorder from stock_allocations a join order_items i on i.id = a.order_item_id
        where i.order_id = ? order by i.product_id`,
      [orderId],
    );
    const reservations = await sql(
      `select l.organization_id, r.reserving_organization_id, r.amount, r.currency, r.status
         from credit_limit_reservations r join credit_limits l on l.id = r.credit_limit_id where r.order_id = ?`,
      [orderId],
    );
    const payments = await sql(`select status, amount, currency from payments where order_id = ?`, [orderId]);
    const cartCompleted = await count(`select count(*)::text as n from carts where completed_order_id = ? and status = 'completed'`, [
      orderId,
    ]);
    return { order, allocations, reservations, payments, cartCompleted };
  }

  function observe(write: () => Promise<string>): Promise<ParityObservation> {
    return observeWrite<string>(
      { em: () => h.em().fork(), objectType: 'order', objectId: (id) => id, probe: (id) => effects(id) },
      write,
    ).then(({ observation }) => observation);
  }

  /** Everything a refused placement must not have written. */
  async function written() {
    return {
      orders: await count(`select count(*)::text as n from orders where organization_id = ?`, [X]),
      entries: await count(`select count(*)::text as n from audit_log_entries where action like 'order.place%'`),
      allocations: await count(`select count(*)::text as n from stock_allocations`),
      reservations: await count(`select count(*)::text as n from credit_limit_reservations`),
    };
  }

  async function refusal(promise: Promise<unknown>): Promise<{ statusCode: number; code: string }> {
    try {
      await promise;
    } catch (error) {
      const e = error as { statusCode?: number; code?: string };
      return { statusCode: e.statusCode ?? 0, code: e.code ?? String(error) };
    }
    throw new Error('expected a refusal');
  }

  const entriesOf = (orderId: string) =>
    h.em().fork().find(AuditLogEntry, { objectType: 'order', objectId: orderId }, { orderBy: { actedAt: 'asc' } });

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<OrderCommandPort>('orderCommandPort');
    await topUpStock(h.em(), [SEED_PRODUCT_101_ID]);
    await setSetting(h, 'related_payers.enabled', true);
    y = await makeOrganization(h.em(), 'Payer Y (186 US11)');
    yBilling = await makeAddress(h.em(), y, 'billing');
    const link = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${X}/related-payers`,
      cookies: ADMIN,
      payload: { payerOrganizationId: y },
    });
    expect(link.statusCode, link.body).toBe(201);
    await withSystemScope('test seed: the payer’s credit and a credit payment method', async () => {
      const em = h.em().fork();
      creditMethod = randomUUID();
      em.create(PaymentMethod, {
        id: creditMethod,
        code: `us11-credit-${creditMethod.slice(0, 8)}`,
        name: { 'en-US': 'Credit limit' },
        kind: 'credit_limit',
        adapter: 'credit_limit',
        statusOnPending: 'new',
        statusOnSuccess: 'paid',
        statusOnFailure: 'cancelled',
      } as never);
      em.create(CreditLimit, { organizationId: y, grantedAmount: '100000.00', currency: 'PLN' } as never);
      await em.flush();
    });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('is registered under its container name', () => {
    expect(typeof port.place).toBe('function');
  });

  it('writes what the checkout writes: the entry, and the same payer, stock, credit and payment effects', async () => {
    const { port: viaPort } = await expectPortParity({
      viaRoute: () =>
        observe(async () => {
          await seedCartForStubCustomer(h.em());
          return checkout(body());
        }),
      viaPort: () =>
        observe(async () => {
          await seedCartForStubCustomer(h.em());
          return (await asWorker(() => port.place(BUYER, body(), { source: 'erp' }))).id;
        }),
    });
    // Issue #2672 — the caller's code is the entry's own column, not a key of the state.
    expect(viaPort.audit.map((e) => [e.action, e.callerSource, e.stateAfter?.source])).toEqual([['order.place', 'erp', undefined]]);
    const sideEffects = viaPort.sideEffects as Awaited<ReturnType<typeof effects>>;
    // The effects compared are the ones that matter: stock allocated, credit reserved on the payer.
    expect(sideEffects.allocations.length).toBeGreaterThan(0);
    expect(sideEffects.reservations).toMatchObject([{ organization_id: y, status: 'active' }]);
    expect(sideEffects.cartCompleted).toBe(1);
  });

  it('bills a payer the rules allow, answers the payer on the record, and records one entry with the system actor and source', async () => {
    await seedCartForStubCustomer(h.em());
    const record = await asWorker(() => port.place(BUYER, body({ paymentMethodId: SEED_PAYMENT_METHOD_ID }), { source: 'erp' }));

    expect(record).toMatchObject({ organizationId: X, payerOrganizationId: y, payer: { organizationId: y, terms: 'buyer' } });
    expect(record).toHaveProperty('nextAction');
    const [row] = await sql<Record<string, unknown>>(`select organization_id, payer_organization_id from orders where id = ?`, [record.id]);
    expect(row).toEqual({ organization_id: X, payer_organization_id: y });

    const entries = await entriesOf(record.id);
    expect(
      entries.map((e) => ({
        action: e.action,
        admin: e.actorAdminUserId ?? null,
        customer: e.actorCustomerAccountId ?? null,
        callerSource: e.callerSource,
        source: (e.stateAfter as Record<string, unknown> | null)?.source,
      })),
    ).toEqual([{ action: 'order.place', admin: null, customer: null, callerSource: 'erp', source: undefined }]);
  });

  it('places without a payer, as the checkout does', async () => {
    await seedCartForStubCustomer(h.em());
    const record = await asWorker(() =>
      port.place(
        BUYER,
        body({ payerOrganizationId: undefined, billingAddressId: SEED_ADDRESS_BILLING_ID, paymentMethodId: SEED_PAYMENT_METHOD_ID }),
      ),
    );
    expect(record.payer ?? null).toBeNull();
    expect((await entriesOf(record.id)).map((e) => e.action)).toEqual(['order.place']);
  });

  it('records an administrator’s placement for a customer as order.place_on_behalf', async () => {
    await seedCartForStubCustomer(h.em());
    const record = await asWorker(() =>
      port.place(
        { ...BUYER, impersonatorAdminUserId: TEST_ADMIN_ID },
        body({ paymentMethodId: SEED_PAYMENT_METHOD_ID }),
        { source: 'erp' },
      ),
    );
    expect((await entriesOf(record.id)).map((e) => e.action)).toEqual(['order.place_on_behalf']);
  });

  describe('refusals write nothing', () => {
    async function expectRefusedWithNothingWritten(
      act: () => Promise<unknown>,
      expected: { statusCode: number; code: string },
    ): Promise<void> {
      await seedCartForStubCustomer(h.em());
      const before = await written();
      expect(await refusal(asWorker(act))).toMatchObject(expected);
      expect(await written()).toEqual(before);
      // The basket the placement would have completed is still the buyer's.
      expect(
        await count(`select count(*)::text as n from carts where customer_account_id = ? and status = 'active'`, [TEST_CUSTOMER_ID]),
      ).toBeGreaterThan(0);
    }

    it('a payer the related-payer rules refuse: the related-payer refusal', async () => {
      const stranger = await makeOrganization(h.em(), 'Stranger (186 US11)');
      const strangerBilling = await makeAddress(h.em(), stranger, 'billing');
      await expectRefusedWithNothingWritten(
        () => port.place(BUYER, body({ payerOrganizationId: stranger, billingAddressId: strangerBilling }), { source: 'erp' }),
        { statusCode: 422, code: 'RELATED_PAYER_NOT_USABLE' },
      );
    });

    it('a payer together with a billing override, as the checkout refuses it', async () => {
      await expectRefusedWithNothingWritten(
        () => port.place(BUYER, body({ billingCompanyName: 'Somebody else' })),
        { statusCode: 422, code: 'VALIDATION_FAILED' },
      );
    });

    it('a payer named while related_payers is off: 503 MODULE_DISABLED; without one the placement is unaffected', async () => {
      await withModuleOff('related_payers', 'deactivated', async () => {
        await expectRefusedWithNothingWritten(() => port.place(BUYER, body(), { source: 'erp' }), {
          statusCode: 503,
          code: 'MODULE_DISABLED',
        });
        await seedCartForStubCustomer(h.em());
        const plain = await asWorker(() =>
          port.place(
            BUYER,
            body({ payerOrganizationId: undefined, billingAddressId: SEED_ADDRESS_BILLING_ID, paymentMethodId: SEED_PAYMENT_METHOD_ID }),
          ),
        );
        expect(plain.payer ?? null).toBeNull();
      });
    });

    it('a malformed source, before anything is read', async () => {
      await expectRefusedWithNothingWritten(() => port.place(BUYER, body(), { source: 'Not A Code' }), {
        statusCode: 422,
        code: 'VALIDATION_FAILED',
      });
    });

    it('an extension no present hook module claims', async () => {
      await expectRefusedWithNothingWritten(() => port.place(BUYER, body(), { extensions: { nobody: { x: 1 } } }), {
        statusCode: 422,
        code: 'COMMAND_EXTENSION_UNCLAIMED',
      });
    });
  });

  describe('a request refused before the placement leaves no working basket behind', () => {
    /** A working basket of the buyer's with one line, as the admin create and one-click write it. */
    async function workingBasket(): Promise<string> {
      const em = h.em().fork();
      const working = em.create(Cart, {
        customerAccountId: TEST_CUSTOMER_ID,
        organizationId: X,
        salesChannelId: await systemDefaultSalesChannelId(em),
        status: 'working',
      });
      await em.flush();
      em.create(CartItem, {
        cartId: working.id,
        productId: SEED_PRODUCT_101_ID,
        quantity: 1,
        unitPrice: '19.9900',
        currency: 'PLN',
      });
      await em.flush();
      return working.id;
    }
    const cartExists = async (id: string) => (await count(`select count(*)::text as n from carts where id = ?`, [id])) === 1;

    it('a request outside the checkout schema: 422 VALIDATION_FAILED, and the working basket is removed', async () => {
      const workingBasketId = await workingBasket();
      expect(await cartExists(workingBasketId)).toBe(true);
      expect(
        await refusal(asWorker(() => port.place(BUYER, body({ billingCompanyName: 'Somebody else' }), { workingBasketId }))),
      ).toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
      expect(await cartExists(workingBasketId)).toBe(false);
    });

    it('a malformed source: 422 VALIDATION_FAILED, and the working basket is removed', async () => {
      const workingBasketId = await workingBasket();
      expect(
        await refusal(asWorker(() => port.place(BUYER, body(), { source: 'Not A Code', workingBasketId }))),
      ).toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
      expect(await cartExists(workingBasketId)).toBe(false);
    });
  });

  describe('an administrator orders through the admin route, not the port (issue #2389)', () => {
    const plain = () =>
      body({ payerOrganizationId: undefined, billingAddressId: SEED_ADDRESS_BILLING_ID, paymentMethodId: SEED_PAYMENT_METHOD_ID });
    const adminContext = resolveTenantContext({ kind: 'admin', adminUserId: TEST_ADMIN_ID });
    const asAdmin = <T>(fn: () => Promise<T>): Promise<T> => runWithTenantContext(adminContext, fn);
    const orders = () => count(`select count(*)::text as n from orders`);
    const FORBIDDEN = { statusCode: 403, code: 'FORBIDDEN' };

    it('refuses an administrator, a job acting for one and one who only names themselves in ctx, writing nothing', async () => {
      await seedCartForStubCustomer(h.em());
      const before = await orders();
      const named = { ...BUYER, impersonatorAdminUserId: TEST_ADMIN_ID };
      expect(await refusal(asAdmin(() => port.place(BUYER, plain())))).toMatchObject(FORBIDDEN);
      expect(await refusal(asAdmin(() => port.place(named, plain())))).toMatchObject(FORBIDDEN);
      expect(
        await refusal(withSystemScopeActingFor(TEST_ADMIN_ID, 'test: a queued job', () => port.place(BUYER, plain()))),
      ).toMatchObject(FORBIDDEN);
      const legacy = h.container.resolve<OrderPlacementPort>('orderPlacementPort');
      expect(await refusal(asAdmin(() => legacy.placeOrder(BUYER, plain())))).toMatchObject(FORBIDDEN);
      expect(await orders()).toBe(before);
    });

    it('refuses with product_visibility_rules off too', async () => {
      await withModuleOff('product_visibility_rules', 'deactivated', async () => {
        expect(await refusal(asAdmin(() => port.place(BUYER, plain())))).toMatchObject(FORBIDDEN);
      });
    });

    it('places for an administrator who impersonates the buyer', async () => {
      await seedCartForStubCustomer(h.em());
      const impersonating = resolveTenantContext({
        kind: 'customer',
        customerAccountId: TEST_CUSTOMER_ID,
        organizationId: X,
        impersonatorAdminUserId: TEST_ADMIN_ID,
      });
      const record = await runWithTenantContext(impersonating, () =>
        port.place({ ...BUYER, impersonatorAdminUserId: TEST_ADMIN_ID }, plain()),
      );
      expect((await entriesOf(record.id)).map((e) => e.action)).toEqual(['order.place_on_behalf']);
    });

    it('leaves POST /api/v1/admin/orders as it was', async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/orders',
        cookies: ADMIN,
        payload: {
          customerAccountId: TEST_CUSTOMER_ID,
          salesChannelId: await systemDefaultSalesChannelId(h.em()),
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }],
          deliveryMethodId: SEED_DELIVERY_METHOD_ID,
          paymentMethodId: SEED_PAYMENT_METHOD_ID,
          deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
          billingAddressId: SEED_ADDRESS_BILLING_ID,
        },
      });
      expect(res.statusCode, res.body).toBe(201);
      const { id } = (res.json() as { data: { id: string } }).data;
      expect((await entriesOf(id)).map((e) => e.action)).toContain('order.place_on_behalf');
    });
  });

  describe('the origin is the acting party’s, never the entry point (issue #1887)', () => {
    let probed: OrderCommandPort;
    const handed: OrderPlaceHookData[] = [];

    beforeAll(() => {
      const registry = sealedCommandHookRegistry({
        hookableActions: [{ moduleId: 'orders', ...toHookableActionDeclaration(ORDER_HOOKABLE_ACTIONS.place) }],
        moduleDependencies: { orders: [], order_probe: ['orders'] },
        hooks: [
          {
            moduleId: 'order_probe',
            entries: [
              {
                id: 'see-origin',
                on: ORDER_HOOKABLE_ACTIONS.place,
                phase: 'beforeCommit',
                handler: async (ctx) => void handed.push(ctx.data),
              },
            ],
          },
        ],
      });
      const bus = new CommandBus(h.orm, h.auditLogService, h.eventBus, { hooks: registry });
      const payments = new PaymentAdapterRegistry();
      for (const adapter of builtInPaymentAdapters()) payments.register(adapter, 'payments');
      const service = new OrderService(h.em, new EventBus() as OrderEventBus, undefined, undefined, undefined, {
        commandBus: bus,
        neighbours: orderServiceNeighbours(h.em),
        resolveTaxRate: async () => 0.23,
        paymentAdapters: () => payments,
        orderStatusRegistry: () => new EnumOrderStatusRegistry(),
        promotion: promotionServiceFor(h),
        promotionUsageFinalizer: h.container.resolve<PromotionUsageFinalizer>('promotionUsageFinalizer'),
      });
      const unused = (): never => {
        throw new Error('not used by place');
      };
      probed = new OrderCommandService({
        commandBus: bus,
        emFactory: h.em,
        transitions: unused,
        graph: unused,
        orders: () => service,
        comments: unused,
      });
    });

    const plainBody = () =>
      body({ payerOrganizationId: undefined, billingAddressId: SEED_ADDRESS_BILLING_ID, paymentMethodId: SEED_PAYMENT_METHOD_ID });

    it('a port call with no administrator — the system actor and a source — is integration, recorded as order.place', async () => {
      handed.length = 0;
      await seedCartForStubCustomer(h.em());
      const record = await asWorker(() => probed.place(BUYER, plainBody(), { source: 'erp' }));
      expect(handed.map((data) => [data.origin, data.orderId])).toEqual([['integration', record.id]]);
      expect((await entriesOf(record.id)).map((e) => [e.action, e.actorCustomerAccountId ?? null])).toEqual([
        ['order.place', null],
      ]);
    });

    it('a call under the buyer’s own customer actor is storefront', async () => {
      handed.length = 0;
      await seedCartForStubCustomer(h.em());
      const buyerContext = resolveTenantContext({ kind: 'customer', customerAccountId: TEST_CUSTOMER_ID, organizationId: X });
      const record = await runWithTenantContext(buyerContext, () => probed.place(BUYER, plainBody()));
      expect(handed.map((data) => [data.origin, data.orderId])).toEqual([['storefront', record.id]]);
      expect((await entriesOf(record.id)).map((e) => [e.action, e.actorCustomerAccountId ?? null])).toEqual([
        ['order.place', TEST_CUSTOMER_ID],
      ]);
    });

    it('an administrator named as the impersonator is on_behalf, whatever the actor', async () => {
      handed.length = 0;
      await seedCartForStubCustomer(h.em());
      const record = await asWorker(() =>
        probed.place({ ...BUYER, impersonatorAdminUserId: TEST_ADMIN_ID }, plainBody(), { source: 'erp' }),
      );
      expect(handed.map((data) => data.origin)).toEqual(['on_behalf']);
      expect((await entriesOf(record.id)).map((e) => e.action)).toEqual(['order.place_on_behalf']);
    });
  });

  it('the deprecated orderPlacementPort.placeOrder runs the same Command, with no source', async () => {
    const legacy = h.container.resolve<OrderPlacementPort>('orderPlacementPort');
    await seedCartForStubCustomer(h.em());
    const record = await asWorker(() => legacy.placeOrder(BUYER, body({ paymentMethodId: SEED_PAYMENT_METHOD_ID })));
    expect(record).toMatchObject({ payer: { organizationId: y } });
    const entries = await entriesOf(record.id);
    expect(entries.map((e) => [e.action, e.callerSource ?? null, (e.stateAfter as Record<string, unknown> | null)?.source])).toEqual([
      ['order.place', null, undefined],
    ]);
  });

  it('answers 503 MODULE_DISABLED while orders is unavailable', async () => {
    await withModuleOff('orders', 'platform-unavailable', async () => {
      expect(
        await refusal(
          (async () => h.container.resolve<OrderCommandPort>('orderCommandPort').place(BUYER, body()))(),
        ),
      ).toMatchObject({ statusCode: 503, code: 'MODULE_DISABLED' });
    });
  });
});
