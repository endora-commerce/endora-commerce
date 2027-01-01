import { describe, expect, it, vi } from 'vitest';
import type { OrderItemRecord, OrderProductPurchase, OrderRecord } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { PurchaseVerificationService } from './purchase-verification.service.js';
import { ReverificationService, reverifyRequestOf, type ReverifiableReview } from './reverification.service.js';

/**
 * `specs/215-product-reviews/` T047b — what a re-check decides (FR-019, research R-5a, option D), over
 * fake ports. The write and its locks are `review-reverify.command.test.ts`; the events against real
 * orders are `backend/test/integration/product_reviews/reverification.test.ts`.
 */

const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ACCOUNT = id(1);
const ORG_A = id(2);
const ORG_B = id(3);
const PRODUCT = id(4);
const EARNED = id(10);
const OTHER = id(11);
const LINE = id(20);
const PLACED = new Date('2026-12-01T10:00:00Z');
const AUTHORED = new Date('2026-12-10T10:00:00Z');

const review = (overrides: Partial<ReverifiableReview> = {}): ReverifiableReview => ({
  id: id(30),
  productId: PRODUCT,
  customerAccountId: ACCOUNT,
  verified: true,
  verifiedOrderId: EARNED,
  authoredAt: AUTHORED,
  version: 3,
  ...overrides,
});

const purchase = (orderId: string, overrides: Partial<OrderProductPurchase> = {}): OrderProductPurchase => ({
  orderId,
  placedAt: PLACED,
  refunded: false,
  lines: [{ orderItemId: LINE, quantity: 2 }],
  ...overrides,
});

interface World {
  account?: Record<string, unknown> | null;
  /** What `orders` answers for the author in the organisation of the account row. */
  purchases?: OrderProductPurchase[];
  /** The stored order, read alone. */
  order?: Partial<OrderRecord> | null;
  returned?: Record<string, number>;
  complaints?: string[];
  returnsPresent?: boolean;
}

function harness(world: World = {}) {
  const account = world.account === undefined ? {} : world.account;
  const orders = {
    listPurchasesOfProductForCustomer: vi.fn(async (_customer: unknown, _product: unknown, options: { limit: number; orderId?: string }) =>
      (world.purchases ?? []).filter((order) => options.orderId === undefined || order.orderId === options.orderId).slice(0, options.limit),
    ),
    findById: vi.fn(async (orderId: string) =>
      world.order === undefined || world.order === null
        ? null
        : ({ id: orderId, organizationId: ORG_A, status: 'completed', paymentStatus: 'paid', placedAt: PLACED, ...world.order } as OrderRecord),
    ),
    listItems: vi.fn(async (orderId: string) => [
      { id: LINE, orderId, productId: PRODUCT, quantity: 2 } as OrderItemRecord,
      { id: id(21), orderId, productId: id(99), quantity: 5 } as OrderItemRecord,
    ]),
  };
  const returns = {
    listReturnedQuantities: vi.fn(async (orderId: string) => (world.returned?.[orderId] ? [{ orderItemId: LINE, quantity: world.returned[orderId]! }] : [])),
    listPriceReductions: vi.fn(async (orderId: string) => (world.complaints?.includes(orderId) ? [{ orderItemId: LINE }] : [])),
  };
  const findById = vi.fn(async () =>
    account === null
      ? null
      : { id: ACCOUNT, organizationId: ORG_A, deletedAt: null, blockedAt: null, anonymizedAt: null, ...account },
  );
  const verification = new PurchaseVerificationService({
    orders: () => orders as never,
    returnsPresent: () => world.returnsPresent ?? true,
    returns: () => returns as never,
  });
  const service = new ReverificationService({
    emFactory: () => {
      throw new Error('a decision reads no row');
    },
    commandBus: { run: vi.fn() } as never,
    verification,
    customerAccounts: () => ({ findById }) as never,
    orders: () => orders as never,
    summaries: { recomputeProduct: vi.fn(async () => undefined) },
    log: { warn: vi.fn() },
  });
  return { service, orders, returns, findById };
}

const KEPT = { verified: true, verifiedOrderId: EARNED, returnsChecked: true };
const GONE = { verified: false, verifiedOrderId: null, returnsChecked: true };

describe('step 1 — the author’s account', () => {
  it('asks in the organisation of the account row, never one the review carries', async () => {
    const { service, orders } = harness({ account: { organizationId: ORG_B }, purchases: [purchase(EARNED)] });
    await service.decide(review(), 'revoke');
    expect(orders.listPurchasesOfProductForCustomer).toHaveBeenCalledWith(
      { customerAccountId: ACCOUNT, organizationId: ORG_B },
      PRODUCT,
      expect.objectContaining({ placedAtOrBefore: AUTHORED }),
    );
  });

  it.each([
    ['missing', null],
    ['deleted', { deletedAt: new Date() }],
    ['blocked', { blockedAt: new Date() }],
    ['anonymised', { anonymizedAt: new Date() }],
    ['without an organisation', { organizationId: null }],
    ['with an organisation that is no id', { organizationId: 'nobody' }],
  ])('an account that is %s confirms nothing, and no order is read', async (_label, account) => {
    const { service, orders } = harness({ account, purchases: [purchase(EARNED)], order: {} });
    expect(await service.decide(review(), 'revoke')).toEqual(GONE);
    expect(orders.listPurchasesOfProductForCustomer).not.toHaveBeenCalled();
    expect(orders.findById).not.toHaveBeenCalled();
  });
});

describe('step 2 — the author’s own orders', () => {
  it('keeps the order that earned the badge while it still counts, though a newer one does too', async () => {
    const { service } = harness({ purchases: [purchase(OTHER), purchase(EARNED)] });
    expect(await service.decide(review(), 'revoke')).toEqual(KEPT);
  });

  it('moves the badge to another qualifying order when the stored one stopped counting', async () => {
    const { service } = harness({ purchases: [purchase(OTHER), purchase(EARNED)], returned: { [EARNED]: 2 } });
    expect(await service.decide(review(), 'revoke')).toEqual({ ...KEPT, verifiedOrderId: OTHER });
  });

  it('keeps the stored order while it counts, though more newer orders than one read answers do not', async () => {
    const newer = Array.from({ length: 20 }, (_, n) => purchase(id(100 + n), { refunded: true }));
    const purchases = [...newer, purchase(EARNED)];
    expect(await harness({ purchases }).service.decide(review(), 'daily')).toEqual(KEPT);
    expect(await harness({ purchases }).service.decide(review({ verified: false }), 'settlement')).toEqual(KEPT);
  });

  it('drops the badge when nothing of the author’s counts', async () => {
    const { service } = harness({ purchases: [purchase(EARNED)], returned: { [EARNED]: 2 }, order: {} });
    expect(await service.decide(review(), 'revoke')).toEqual(GONE);
  });

  it('drops it when the author no longer reaches a colleague’s order of the same organisation', async () => {
    const { service } = harness({ purchases: [], order: { organizationId: ORG_A } });
    expect(await service.decide(review(), 'revoke')).toEqual(GONE);
  });

  it('a payment grants the badge for any qualifying order', async () => {
    const { service } = harness({ purchases: [purchase(OTHER)] });
    expect(await service.decide(review({ verified: false, verifiedOrderId: null }), 'grant')).toEqual({ ...KEPT, verifiedOrderId: OTHER });
  });
});

describe('a settlement restores the badge for the order that earned it, and for no other', () => {
  const dropped = review({ verified: false });

  it('restores it once the complaint is recorded', async () => {
    const refunded = purchase(EARNED, { refunded: true });
    expect(await harness({ purchases: [refunded], order: { paymentStatus: 'refunded' } }).service.decide(dropped, 'settlement')).toEqual(GONE);
    expect(await harness({ purchases: [refunded], complaints: [EARNED] }).service.decide(dropped, 'settlement')).toEqual(KEPT);
  });

  it('does not look at another qualifying order', async () => {
    const { service } = harness({ purchases: [purchase(OTHER), purchase(EARNED)], returned: { [EARNED]: 2 } });
    expect(await service.decide(dropped, 'settlement')).toEqual(GONE);
  });

  it('but a badge that would drop at a settlement may still move', async () => {
    const { service } = harness({ purchases: [purchase(OTHER), purchase(EARNED)], returned: { [EARNED]: 2 } });
    expect(await service.decide(review(), 'settlement')).toEqual({ ...KEPT, verifiedOrderId: OTHER });
  });
});

describe('step 3 — a stored order of another organisation', () => {
  const moved = { account: { organizationId: ORG_B }, purchases: [] as OrderProductPurchase[] };

  it('keeps the badge while that order is good', async () => {
    const { service, orders } = harness({ ...moved, order: {} });
    expect(await service.decide(review(), 'revoke')).toEqual(KEPT);
    // That one order, and no search of its organisation.
    expect(orders.findById.mock.calls).toEqual([[EARNED]]);
    expect(orders.listPurchasesOfProductForCustomer.mock.calls.map(([customer]) => customer)).toEqual([
      // The stored order by itself, then the newest ones: both only in the author's own organisation.
      { customerAccountId: ACCOUNT, organizationId: ORG_B },
      { customerAccountId: ACCOUNT, organizationId: ORG_B },
    ]);
  });

  it.each([
    ['cancelled', { order: { status: 'cancelled' } }],
    ['unpaid', { order: { paymentStatus: 'awaiting_payment' } }],
    ['failed', { order: { paymentStatus: 'failed' } }],
    ['refunded without a complaint', { order: { paymentStatus: 'refunded' } }],
    ['returned in full', { order: {}, returned: { [EARNED]: 2 } }],
    ['gone', { order: null }],
  ] as Array<[string, World]>)('drops it when that order is %s', async (_label, world) => {
    expect(await harness({ ...moved, ...world }).service.decide(review(), 'revoke')).toEqual(GONE);
  });

  it('a refunded one with a complaint settled for the product keeps it', async () => {
    const { service } = harness({ ...moved, order: { paymentStatus: 'refunded' }, complaints: [EARNED] });
    expect(await service.decide(review(), 'revoke')).toEqual(KEPT);
  });

  it('a payment on it never grants a badge to a review that has none stored', async () => {
    const { service, orders } = harness({ ...moved, order: {} });
    expect(await service.decide(review({ verified: false, verifiedOrderId: null }), 'grant')).toEqual(GONE);
    expect(orders.findById).not.toHaveBeenCalled();
  });
});

describe('while `returns` is absent', () => {
  const off = { returnsPresent: false };

  it('nothing is granted and nothing moves', async () => {
    const { service, orders } = harness({ ...off, purchases: [purchase(OTHER)], order: { status: 'cancelled' } });
    expect(await service.decide(review({ verified: false, verifiedOrderId: null }), 'grant')).toEqual({ ...GONE, returnsChecked: false });
    expect(await service.decide(review(), 'revoke')).toEqual({ ...GONE, returnsChecked: false });
    expect(orders.listPurchasesOfProductForCustomer).not.toHaveBeenCalled();
  });

  it.each([
    ['cancelled', { status: 'cancelled' }, false],
    ['unpaid', { paymentStatus: 'failed' }, false],
    ['paid', {}, true],
    // Whether a complaint explains the refund cannot be asked, so the order alone does not decide.
    ['refunded', { paymentStatus: 'refunded' }, true],
  ] as const)('a badge whose order is %s: kept = %s', async (_label, order, kept) => {
    const { service, returns } = harness({ ...off, order: order as Partial<OrderRecord> });
    const expected = kept ? { ...KEPT, returnsChecked: false } : { ...GONE, returnsChecked: false };
    expect(await service.decide(review(), 'revoke')).toEqual(expected);
    expect(returns.listReturnedQuantities).not.toHaveBeenCalled();
  });
});

describe('a run over several reviews', () => {
  function run(outcomes: Array<Error | 'unchanged'>) {
    const { service } = harness();
    const warn = vi.fn();
    (service as unknown as { deps: { log: unknown } }).deps.log = { warn };
    let next = 0;
    vi.spyOn(service, 'reverify').mockImplementation(async () => {
      const outcome = outcomes[next++]!;
      if (outcome instanceof Error) throw outcome;
      return outcome;
    });
    return { service, warn };
  }

  it('a failure skips that review only, and the log holds counts and codes, never a message', async () => {
    const { service, warn } = run([new Error(`S215-SECRET ${EARNED}`), new HttpError(500, 'INTERNAL' as never, 'S215-SECRET'), 'unchanged']);
    const report = await service.reverifyAll([id(30), id(31), id(32)], 'revoke');
    expect(report).toEqual({ checked: 3, changed: 0, skipped: 2 });
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('INTERNAL');
    expect(logged).not.toContain('S215-SECRET');
    expect(logged).not.toContain(EARNED);
  });

  it('a module switched off underneath stops the run', async () => {
    const { service } = run([new ModuleDisabledError('orders'), 'unchanged']);
    await expect(service.reverifyAll([id(30), id(31)], 'revoke')).rejects.toThrow(ModuleDisabledError);
  });
});

describe('what an event asks for', () => {
  it.each([
    ['order.cancelled.v1', {}, 'revoke'],
    ['payment.failed.v1', {}, 'revoke'],
    ['payment.refunded.v1', {}, 'revoke'],
    ['payment.received.v1', {}, 'grant'],
    ['return.refund.settled.v1', {}, 'settlement'],
    ['order.payment_status_changed.v1', { to: 'paid' }, 'grant'],
    ['order.payment_status_changed.v1', { to: 'deferred' }, 'grant'],
    ['order.payment_status_changed.v1', { to: 'refunded' }, 'revoke'],
    ['order.payment_status_changed.v1', { to: 'awaiting_payment' }, 'revoke'],
  ])('%s %j → %s', (eventName, extra, trigger) => {
    expect(reverifyRequestOf(eventName, { orderId: EARNED, organizationId: ORG_A, ...extra })).toEqual({ trigger, orderId: EARNED });
  });

  it.each([null, undefined, 'text', {}, { orderId: null }, { orderId: 7 }, { orderId: 'not-an-id' }])('ignores %j', (payload) => {
    for (const name of ['order.cancelled.v1', 'return.refund.settled.v1', 'payment.received.v1']) expect(reverifyRequestOf(name, payload)).toBeNull();
  });

  it('ignores an event it does not know', () => {
    expect(reverifyRequestOf('order.placed.v1', { orderId: EARNED })).toBeNull();
  });
});
