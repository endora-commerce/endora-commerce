import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  OrderCommandPort,
  PaymentMethodReadPort,
  PaymentMethodRecord,
  ReceivePayment,
} from '@endora-commerce/contracts';
import { settlementMismatchesOf } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import type {
  OrderPaymentSettlementEffectsPort,
  OrderPaymentStatusApplyPort,
} from '@endora-commerce/mod-orders/ports';
import type { Payment } from '../entities/payment.entity.js';
import { ReceivePaymentHandler, type PaymentEventBus } from './receive-payment-handler.js';

/**
 * A settlement is applied only when its amount and currency match what the
 * payment attempt was owed.
 *
 * A gateway reports the amount and currency the provider settled. When they
 * differ from the attempt's own `amount` / `currency`, the payment stays where
 * it was, the order's payment status is not asked to move, no lifecycle
 * transition is requested, no `payment.received.v1` is emitted (so no "paid"
 * e-mail is sent, since that e-mail is the event's subscriber), and the
 * difference is recorded on the attempt for follow-up. The call answers
 * normally, so a gateway's webhook can acknowledge the provider.
 *
 * Amounts are compared exactly, never rounded (`specs/conventions/pricing.md`:
 * an amount an integration reports with more than two places is not rounded),
 * so 100.004 is not 100.00.
 */

interface Harness {
  handler: ReceivePaymentHandler;
  payment: Payment;
  applied: Array<{ orderId: string; paymentStatus: string }>;
  transitions: Array<{ orderId: string; to: string }>;
  drained: string[];
  events: Array<{ name: string; payload: unknown }>;
  warnings: Array<{ details: object; message: string }>;
  flushes: () => number;
}

function method(): PaymentMethodRecord {
  return {
    id: 'pm-1',
    code: 'gw',
    name: { default: 'Gateway' },
    kind: 'gateway',
    adapter: 'test_gateway',
    status: 'active',
    additionalPrice: '0.00',
    statusOnPending: 'new',
    statusOnSuccess: 'paid',
    statusOnFailure: 'on_hold',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function harness(owed: { amount: string; currency: string } = { amount: '100.00', currency: 'PLN' }, due?: number): Harness {
  const payment = {
    id: 'pay-1',
    orderId: 'ord-1',
    paymentMethodId: 'pm-1',
    status: 'awaiting_payment',
    amount: owed.amount,
    refundedAmount: '0',
    currency: owed.currency,
    attemptNo: 1,
    paidAt: null,
    externalReference: null,
    providerDetails: null,
    failureReason: null,
  } as unknown as Payment;

  let flushes = 0;
  const tx = {
    // The order has this one payment (issue #3807).
    find: async () => [],
    findOne: async () => payment,
    flush: async () => {
      flushes += 1;
    },
    transactional: async <T>(cb: (inner: EntityManager) => Promise<T>): Promise<T> =>
      cb(tx as unknown as EntityManager),
  };

  const applied: Harness['applied'] = [];
  const applyPort: OrderPaymentStatusApplyPort = {
    applyPaymentStatus: async (_em, input) => {
      applied.push({ orderId: input.orderId, paymentStatus: input.paymentStatus });
      return {
        orderId: input.orderId,
        status: 'new',
        paymentStatus: input.paymentStatus,
        outcome: 'applied',
        owesEffects: input.paymentStatus === 'paid',
      };
    },
  };

  const drained: string[] = [];
  const effects: OrderPaymentSettlementEffectsPort = {
    drainForOrder: async (orderId) => {
      drained.push(orderId);
    },
  };

  const transitions: Harness['transitions'] = [];
  const commands: Pick<OrderCommandPort, 'applyStatus'> = {
    applyStatus: async (orderId, input) => {
      transitions.push({ orderId, to: input.to });
      return { applied: true, from: 'new', to: input.to };
    },
  };

  const record = method();
  const methods: PaymentMethodReadPort = {
    findById: async () => record,
    findByIds: async () => [record],
    findByCode: async () => record,
    listAll: async () => [record],
    listActive: async () => [record],
    isAvailableInChannel: async () => true,
  };

  const events: Harness['events'] = [];
  const bus = {
    emit: (name: string, payload: unknown) => {
      events.push({ name, payload });
    },
  } as unknown as PaymentEventBus;

  const warnings: Harness['warnings'] = [];
  const handler = new ReceivePaymentHandler(
    () => tx as unknown as EntityManager,
    methods,
    commands,
    applyPort,
    effects,
    { warn: (details, message) => warnings.push({ details, message }) },
    bus,
    { findByOrderId: async () => (due === undefined ? null : { lowered: 100 - due, due }) },
  );

  return { handler, payment, applied, transitions, drained, events, warnings, flushes: () => flushes };
}

/**
 * `ReceivePayment` as it is after this change. Written as a widening of the
 * published input so this file states the fields a gateway now reports.
 */
type SettlementInput = ReceivePayment & { amount?: number; currency?: string };

function settle(h: Harness, over: Partial<SettlementInput> = {}) {
  const input: SettlementInput = {
    paymentId: 'pay-1',
    outcome: 'success',
    externalReference: 'psp-ref-1',
    ...over,
  };
  return h.handler.receive(input as ReceivePayment);
}

function expectLeftPending(h: Harness): void {
  expect(h.payment.status).toBe('awaiting_payment');
  expect(h.payment.paidAt ?? null).toBeNull();
  expect(h.applied).toEqual([]);
  expect(h.transitions).toEqual([]);
  expect(h.drained).toEqual([]);
  expect(h.events).toEqual([]);
}

describe('ReceivePaymentHandler — a settlement is applied only when its amount and currency match what was owed', () => {
  it('marks the payment paid when the settled amount and currency match', async () => {
    const h = harness();

    const res = await settle(h, { amount: 100, currency: 'PLN' });

    expect(res.status).toBe('paid');
    expect(res.idempotent).toBe(false);
    expect((res as { settlementMismatch?: unknown }).settlementMismatch).toBeUndefined();
    expect(h.payment.status).toBe('paid');
    expect(h.applied).toEqual([{ orderId: 'ord-1', paymentStatus: 'paid' }]);
    expect(h.transitions).toEqual([{ orderId: 'ord-1', to: 'paid' }]);
    expect(h.events.map((e) => e.name)).toEqual(['payment.received.v1']);
    expect(h.payment.providerDetails?.['settlementMismatch']).toBeUndefined();
  });

  it('treats the currency code case-insensitively and trailing zeros as insignificant', async () => {
    const h = harness();

    const res = await settle(h, { amount: 100.0, currency: 'pln' });

    expect(res.status).toBe('paid');
    expect(h.events.map((e) => e.name)).toEqual(['payment.received.v1']);
  });

  it('takes the amount a return lowered the order to, and holds it as received (#3757)', async () => {
    const h = harness(undefined, 70);

    const res = await settle(h, { amount: 70, currency: 'PLN' });

    expect(res.status).toBe('paid');
    expect(res.settlementMismatch).toBeUndefined();
    expect(h.payment.amount).toBe('70.00');
    expect(h.applied).toEqual([{ orderId: 'ord-1', paymentStatus: 'paid' }]);
  });

  it('still takes the first amount of an attempt opened before the return (#3757)', async () => {
    const h = harness(undefined, 70);

    expect((await settle(h, { amount: 100, currency: 'PLN' })).status).toBe('paid');
    expect(h.payment.amount).toBe('100.00');
  });

  it.each([
    { reported: { amount: 80, currency: 'PLN' }, differs: { amountDiffers: true, currencyDiffers: false } },
    { reported: { amount: 70, currency: 'EUR' }, differs: { amountDiffers: false, currencyDiffers: true } },
  ])('keeps $reported.amount $reported.currency a mismatch with the lowered amount (#3757)', async ({ reported, differs }) => {
    const h = harness(undefined, 70);

    const res = await settle(h, reported);

    expectLeftPending(h);
    expect(h.payment.amount).toBe('100.00');
    expect(res.settlementMismatch).toMatchObject({ ...differs, expectedAmount: '70.00' });
  });

  it('applies a settlement that reports no amount or currency as before', async () => {
    const h = harness();

    const res = await settle(h);

    expect(res.status).toBe('paid');
    expect(h.applied).toEqual([{ orderId: 'ord-1', paymentStatus: 'paid' }]);
    expect(h.events.map((e) => e.name)).toEqual(['payment.received.v1']);
  });

  it('warns that a successful settlement reporting no amount or currency will be refused once both are required', async () => {
    const h = harness();

    await settle(h, { amount: 100 });

    expect(h.warnings).toEqual([
      expect.objectContaining({
        details: expect.objectContaining({ paymentId: expect.any(String), missing: ['currency'] }),
        message: expect.stringContaining('required in a later minor release'),
      }),
    ]);
  });

  it('does not warn when the settlement reports both amount and currency', async () => {
    const h = harness();

    await settle(h, { amount: 100, currency: 'PLN' });

    expect(h.warnings).toEqual([]);
  });

  it.each([
    { notified: 99.99, text: '99.99' },
    { notified: 100.01, text: '100.01' },
  ])('leaves the payment pending and records the difference when $text is settled against 100.00 owed', async ({ notified, text }) => {
    const h = harness();

    const res = await settle(h, { amount: notified, currency: 'PLN' });

    expectLeftPending(h);
    expect(res).toMatchObject({
      paymentId: 'pay-1',
      status: 'awaiting_payment',
      orderStatus: null,
      idempotent: false,
      settlementMismatch: {
        amountDiffers: true,
        currencyDiffers: false,
        expectedAmount: '100.00',
        expectedCurrency: 'PLN',
        notifiedAmount: text,
        notifiedCurrency: 'PLN',
        externalReference: 'psp-ref-1',
      },
    });
    expect(h.payment.providerDetails).toMatchObject({
      settlementMismatch: {
        amountDiffers: true,
        currencyDiffers: false,
        expectedAmount: '100.00',
        expectedCurrency: 'PLN',
        notifiedAmount: text,
        notifiedCurrency: 'PLN',
        externalReference: 'psp-ref-1',
      },
    });
    expect(typeof (h.payment.providerDetails?.['settlementMismatch'] as { recordedAt?: unknown }).recordedAt).toBe(
      'string',
    );
    // The provider's reference is recorded with the difference, not stamped as
    // the attempt's own: the attempt has not been settled by it.
    expect(h.payment.externalReference ?? null).toBeNull();
    expect(h.warnings).toHaveLength(1);
    expect(h.warnings[0]!.details).toMatchObject({
      paymentId: 'pay-1',
      orderId: 'ord-1',
      expectedAmount: '100.00',
      notifiedAmount: text,
    });
  });

  it('leaves the payment pending and records the difference when the currency differs', async () => {
    const h = harness();

    const res = await settle(h, { amount: 100, currency: 'EUR' });

    expectLeftPending(h);
    expect(res.status).toBe('awaiting_payment');
    expect(res).toMatchObject({
      settlementMismatch: {
        amountDiffers: false,
        currencyDiffers: true,
        expectedAmount: '100.00',
        expectedCurrency: 'PLN',
        notifiedAmount: '100',
        notifiedCurrency: 'EUR',
      },
    });
    expect(h.payment.providerDetails).toMatchObject({
      settlementMismatch: { currencyDiffers: true, notifiedCurrency: 'EUR' },
    });
  });

  it('does not round a notified amount with more than two places: 100.004 does not match 100.00', async () => {
    const h = harness();

    const res = await settle(h, { amount: 100.004, currency: 'PLN' });

    expectLeftPending(h);
    expect(res).toMatchObject({
      status: 'awaiting_payment',
      settlementMismatch: { amountDiffers: true, notifiedAmount: '100.004', expectedAmount: '100.00' },
    });
  });

  it('compares only what the gateway reported: an amount alone is still compared', async () => {
    const h = harness();

    const res = await settle(h, { amount: 99.99 });

    expectLeftPending(h);
    expect(res).toMatchObject({
      settlementMismatch: { amountDiffers: true, currencyDiffers: false, notifiedCurrency: null },
    });
  });

  it('records a repeated identical differing settlement once, and answers it as a repeat', async () => {
    const h = harness();

    await settle(h, { amount: 99.99, currency: 'PLN' });
    const first = structuredClone(h.payment.providerDetails);
    const flushesAfterFirst = h.flushes();

    const again = await settle(h, { amount: 99.99, currency: 'PLN' });

    expectLeftPending(h);
    expect(again).toMatchObject({ status: 'awaiting_payment', idempotent: true, settlementMismatch: { amountDiffers: true } });
    expect(h.payment.providerDetails).toEqual(first);
    expect(h.flushes()).toBe(flushesAfterFirst);
  });

  it('keeps every difference, a repeated one once, and reads a single one recorded before (#3765)', async () => {
    const h = harness();
    const old = { amountDiffers: true, currencyDiffers: false, expectedAmount: '100.00', expectedCurrency: 'PLN', notifiedAmount: '40', notifiedCurrency: 'PLN', externalReference: 'psp-ref-1', recordedAt: '2026-12-01T10:00:00.000Z' };
    h.payment.providerDetails = { settlementMismatch: old };
    const kept = () => settlementMismatchesOf(h.payment.providerDetails).map((entry) => entry.notifiedAmount);

    await settle(h, { amount: 99.99, currency: 'PLN' });
    expect(kept()).toEqual(['40', '99.99']);
    expect((await settle(h, { amount: 40, currency: 'PLN' })).settlementMismatch).toEqual(old);
    expect(kept()).toEqual(['40', '99.99']);

    // A decline afterwards says nothing of the money that came.
    await settle(h, { outcome: 'failure', failureReason: 'declined', providerDetails: { state: 'declined' } });
    expect(kept()).toEqual(['40', '99.99']);
    expect(h.payment.providerDetails).toMatchObject({ state: 'declined' });
  });

  it.each(['success', 'failure'] as const)('keeps the money reported before a %s that brings details of its own (#3765)', async (outcome) => {
    const h = harness();
    await settle(h, { amount: 40, currency: 'PLN' });
    await settle(h, { outcome, amount: 100, currency: 'PLN', providerDetails: { state: 'final' } });
    expect(h.payment.providerDetails).toMatchObject({ state: 'final', settlementMismatch: { notifiedAmount: '40' } });
    expect(settlementMismatchesOf(h.payment.providerDetails).map((entry) => entry.notifiedAmount)).toEqual(['40']);
  });

  it('keeps no more than twenty', async () => {
    const h = harness();
    for (let i = 1; i <= 22; i += 1) await settle(h, { amount: i, currency: 'PLN' });
    const kept = settlementMismatchesOf(h.payment.providerDetails);
    expect([kept.length, kept[0]!.notifiedAmount, kept[19]!.notifiedAmount]).toEqual([20, '3', '22']);
  });

  it('keeps the latest difference when a different differing settlement arrives', async () => {
    const h = harness();

    await settle(h, { amount: 99.99, currency: 'PLN' });
    const second = await settle(h, { amount: 99.98, currency: 'PLN' });

    expect(second).toMatchObject({ idempotent: false, settlementMismatch: { notifiedAmount: '99.98' } });
    expect(h.payment.providerDetails).toMatchObject({ settlementMismatch: { notifiedAmount: '99.98' } });
  });

  it('applies a later matching settlement after a differing one', async () => {
    const h = harness();

    await settle(h, { amount: 99.99, currency: 'PLN' });
    const res = await settle(h, { amount: 100, currency: 'PLN' });

    expect(res.status).toBe('paid');
    expect(h.events.map((e) => e.name)).toEqual(['payment.received.v1']);
  });

  it('does not compare amounts on a failure outcome', async () => {
    const h = harness();

    const res = await settle(h, { outcome: 'failure', failureReason: 'declined', amount: 1, currency: 'EUR' });

    expect(res.status).toBe('failed');
    expect(h.events.map((e) => e.name)).toEqual(['payment.failed.v1']);
    expect(h.payment.providerDetails?.['settlementMismatch']).toBeUndefined();
  });

  it('answers a differing settlement for an already paid payment as a repeat, without recording it', async () => {
    const h = harness();
    await settle(h, { amount: 100, currency: 'PLN' });
    h.events.length = 0;

    const res = await settle(h, { amount: 99.99, currency: 'PLN' });

    expect(res).toMatchObject({ status: 'paid', idempotent: true });
    expect(h.events).toEqual([]);
    expect(h.payment.providerDetails?.['settlementMismatch']).toBeUndefined();
  });
});
