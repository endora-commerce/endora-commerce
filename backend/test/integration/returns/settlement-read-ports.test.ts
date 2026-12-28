import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  CorrectiveInvoicePort,
  CreditTopupPort,
  CreditTopupReadPort,
  IssuedCorrectionReadPort,
  PaymentRefundPort,
  PaymentRefundRecordReadPort,
} from '@endora-commerce/contracts';
import { CreditLimit, Order, OrderItem, Organization, Payment } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { gatewayRefundRegistryOf } from '../../helpers/package-singletons.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { resolveTenantContext } from '@endora-commerce/platform/composition';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { ADMIN_COOKIE, seedReturnableOrder } from './helpers.js';

const ADAPTER = 'settlement_read_ports';

/**
 * Issue #2903 — what a settlement left unfinished needs to know of its first
 * attempt: whether the gateway was asked for the refund, whether credit was
 * given, and what the correction issued for the case credits. Each is read from
 * the module that wrote it, under the key the settlement used: the case id.
 */
describe('returns — what an unfinished settlement can read back (#2903)', () => {
  let h: BackendServerHandle;
  let gateway: () => Promise<{ state: 'issued' }>;

  beforeAll(async () => {
    h = await setupBackendServer();
    await setSellerSettings(h);
    gatewayRefundRegistryOf(h.container).register({ adapterKey: ADAPTER, refund: () => gateway() }, 'payments');
  });

  afterAll(async () => {
    gatewayRefundRegistryOf(h.container).unregister(ADAPTER);
    await teardownBackendServer(h);
  });

  const system = <T>(body: () => Promise<T>) => withSystemScope('test: settlement read ports', body);

  async function gatewayOrder(): Promise<string> {
    return system(async () => {
      const em = h.em().fork();
      const { orderId } = await seedReturnableOrder(em);
      const order = await em.findOneOrFail(Order, { id: orderId });
      order.paymentMethodSnapshot = { code: ADAPTER, name: 'Test gateway', kind: 'gateway', adapter: ADAPTER };
      em.persist(
        em.create(Payment, {
          orderId,
          paymentMethodId: order.paymentMethodId,
          status: 'paid',
          amount: '100.00',
          refundedAmount: '0.00',
          currency: 'PLN',
        }),
      );
      await em.flush();
      return orderId;
    });
  }

  it('answers the gateway refund asked under a key, with its state', async () => {
    const refunds = h.container.resolve<PaymentRefundPort>('paymentRefundPort');
    const records = h.container.resolve<PaymentRefundRecordReadPort>('paymentRefundRecordReadPort');
    const orderId = await gatewayOrder();
    const key = randomUUID();
    const refund = () => system(() => refunds.refund({ orderId, amount: 40, currency: 'PLN', idempotencyKey: key }));

    expect(await records.findByIdempotencyKey(key)).toBeNull();
    gateway = async () => {
      throw new Error('test: the gateway did not answer');
    };
    await expect(refund()).rejects.toThrow('did not answer');
    expect(await records.findByIdempotencyKey(key)).toEqual({ amount: '40.00', currency: 'PLN', state: 'pending', reported: '0.00', otherStatedMade: false, askedAt: expect.any(String) });
    gateway = async () => ({ state: 'issued' });
    await refund();
    expect(await records.findByIdempotencyKey(key)).toEqual({ amount: '40.00', currency: 'PLN', state: 'issued', reported: '0.00', otherStatedMade: false, askedAt: expect.any(String) });
  });

  it('answers the credit given for a case, also to a reader who does not reach the credited Organization', async () => {
    const topup = h.container.resolve<CreditTopupPort>('creditTopupPort');
    const read = h.container.resolve<CreditTopupReadPort>('creditTopupReadPort');
    const returnCaseId = randomUUID();
    const organizationId = await system(async () => {
      const em = h.em().fork();
      const org = em.create(Organization, {
        name: 'Issue 2903 payer',
        taxId: 'PL2903000001',
        status: 'active',
        vatStatus: 'vat_payer',
        registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
      });
      await em.persist(org).flush();
      await em.persist(em.create(CreditLimit, { organizationId: org.id, grantedAmount: '100.00', currency: 'PLN' })).flush();
      return org.id;
    });

    expect(await system(() => read.findForReturnCase(returnCaseId))).toBeNull();
    await system(() => topup.creditFromReturn({ organizationId, amount: 12.5, currency: 'PLN', returnCaseId, owedOrderId: null }));
    const elsewhere = resolveTenantContext(
      { kind: 'admin', adminUserId: TEST_ADMIN_ID },
      { allowAll: false, allowedOrganizationIds: [randomUUID()] },
    );
    await runWithTenantContext(elsewhere, async () => {
      // The reader does not reach the credited Organization's rows.
      expect(await h.em().fork().findOne(CreditLimit, { organizationId })).toBeNull();
      expect(await read.findForReturnCase(returnCaseId)).toEqual({
        amount: '12.50',
        currency: 'PLN',
        resolution: 'credit',
        reservationLowered: '0.00',
      });
    });
  });

  it('answers what the correction issued under a key credits, line by line', async () => {
    const corrections = h.container.resolve<CorrectiveInvoicePort>('correctiveInvoicePort');
    const read = h.container.resolve<IssuedCorrectionReadPort>('issuedCorrectionReadPort');
    const { orderId, itemIds } = await system(() => seedReturnableOrder(h.em().fork()));
    const invoice = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind: 'invoice' },
    });
    expect(invoice.statusCode, invoice.body).toBe(201);
    const item = await system(() => h.em().fork().findOneOrFail(OrderItem, { id: itemIds[0]! }));
    const key = randomUUID();

    expect(await read.findByIdempotencyKey(key)).toBeNull();
    const issued = await system(() =>
      corrections.createCorrection({
        orderId,
        currency: 'PLN',
        total: 60,
        idempotencyKey: key,
        lines: [{ orderItemId: item.id, productName: 'Widget', quantity: 1, amount: 60, basis: 'returned_goods' }],
      }),
    );
    if (!issued.issued) throw new Error('no correction was issued');
    expect(await read.findByIdempotencyKey(key)).toEqual({
      invoiceId: issued.invoiceId,
      number: issued.number,
      currency: 'PLN',
      total: '60.00',
      issuedAt: expect.any(Date),
      lines: [{ kind: 'goods', orderItemId: item.id, quantity: 1, gross: '60.00' }],
    });
  });
});
