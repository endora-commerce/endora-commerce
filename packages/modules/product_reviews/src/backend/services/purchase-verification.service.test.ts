import { describe, expect, it, vi } from 'vitest';
import {
  PRODUCT_REVIEW_VERIFICATION_RULE,
  type OrderProductPurchase,
  type OrderReturnedQuantity,
} from '@endora-commerce/contracts';
import { PURCHASE_CANDIDATE_LIMIT, PurchaseVerificationService } from './purchase-verification.service.js';

/**
 * `specs/215-product-reviews/` T035b, T035c — the verified-purchase rule as `product_reviews`
 * composes it from `orders`' and `returns`' answers (FR-012; rulings OQ-4, OQ-7, S2;
 * contracts/ports-and-events.md §1a).
 */

const AUTHOR = { customerAccountId: 'a0000000-0000-4000-8000-000000000001', organizationId: 'b0000000-0000-4000-8000-000000000001' };
const PRODUCT = 'c0000000-0000-4000-8000-000000000001';
const CUT_OFF = new Date('2026-12-20T12:00:00.000Z');
const day = (n: number) => new Date(CUT_OFF.getTime() - n * 86_400_000);

function purchase(orderId: string, placedAt: Date, lines: Array<[orderItemId: string, quantity: number]>, refunded = false): OrderProductPurchase {
  return { orderId, placedAt, refunded, lines: lines.map(([orderItemId, quantity]) => ({ orderItemId, quantity })) };
}

function fakes(input: {
  purchases: OrderProductPurchase[];
  returned?: Record<string, OrderReturnedQuantity[]>;
  /** The lines with complaint money, by order. */
  complaints?: Record<string, string[]>;
  returnsPresent?: boolean;
}) {
  const orders = { listPurchasesOfProductForCustomer: vi.fn(async () => input.purchases) };
  const returnsPort = {
    listReturnedQuantities: vi.fn(async (orderId: string) => input.returned?.[orderId] ?? []),
    listPriceReductions: vi.fn(async (orderId: string) =>
      (input.complaints?.[orderId] ?? []).map((orderItemId) => ({ orderItemId, gross: '10.00' })),
    ),
  };
  const returns = vi.fn(() => returnsPort);
  const service = new PurchaseVerificationService({
    orders: () => orders as never,
    returnsPresent: () => input.returnsPresent ?? true,
    returns,
  });
  return { service, orders, returns, returnsPort };
}

const returned = (orderItemId: string, quantity: number): OrderReturnedQuantity =>
  ({ orderItemId, quantity, discount: '0.00' }) as OrderReturnedQuantity;

describe('PurchaseVerificationService.verify', () => {
  it('one order with nothing returned verifies, by that order', async () => {
    const { service } = fakes({ purchases: [purchase('o1', day(3), [['i1', 1]])] });
    expect(await service.verify(AUTHOR, PRODUCT, CUT_OFF)).toEqual({
      verified: true,
      verifiedOrderId: 'o1',
      returnsChecked: true,
    });
  });

  it('a partial return keeps it', async () => {
    const { service } = fakes({ purchases: [purchase('o1', day(3), [['i1', 2]])], returned: { o1: [returned('i1', 1)] } });
    expect((await service.verify(AUTHOR, PRODUCT, CUT_OFF)).verifiedOrderId).toBe('o1');
  });

  it('a full return across two lines of the product does not verify', async () => {
    const { service } = fakes({
      purchases: [purchase('o1', day(3), [['i1', 1], ['i2', 2]])],
      // `returns` may answer one line twice (a line refused at delivery comes back as a second row).
      returned: { o1: [returned('i1', 1), returned('i2', 1), returned('i2', 1)] },
    });
    expect(await service.verify(AUTHOR, PRODUCT, CUT_OFF)).toEqual({ verified: false, verifiedOrderId: null, returnsChecked: true });
  });

  it('a newer order fully returned and an older one kept verifies by the older', async () => {
    const { service } = fakes({
      purchases: [purchase('new', day(1), [['n1', 1]]), purchase('old', day(9), [['o1', 1]])],
      returned: { new: [returned('n1', 1)] },
    });
    expect((await service.verify(AUTHOR, PRODUCT, CUT_OFF)).verifiedOrderId).toBe('old');
  });

  it('no candidate does not verify', async () => {
    const { service, returns } = fakes({ purchases: [] });
    expect(await service.verify(AUTHOR, PRODUCT, CUT_OFF)).toEqual({ verified: false, verifiedOrderId: null, returnsChecked: true });
    expect(returns).not.toHaveBeenCalled();
  });

  it('asks orders for the author’s purchases placed by the cut-off, at most 20', async () => {
    const { service, orders } = fakes({ purchases: [] });
    await service.verify(AUTHOR, PRODUCT, CUT_OFF);
    expect(PURCHASE_CANDIDATE_LIMIT).toBe(20);
    expect(orders.listPurchasesOfProductForCustomer).toHaveBeenCalledWith(AUTHOR, PRODUCT, {
      placedAtOrBefore: CUT_OFF,
      limit: 20,
      includeRefunded: true,
    });
  });

  describe('an order refunded as a whole', () => {
    const refunded = purchase('o1', day(3), [['i1', 2], ['i2', 1]], true);

    it('counts for a line with complaint money and a unit not returned', async () => {
      const { service } = fakes({ purchases: [refunded], returned: { o1: [returned('i1', 1)] }, complaints: { o1: ['i1'] } });
      expect(await service.verify(AUTHOR, PRODUCT, CUT_OFF)).toEqual({ verified: true, verifiedOrderId: 'o1', returnsChecked: true });
    });

    it('does not count when the line with complaint money came back, though another line did not', async () => {
      const { service } = fakes({ purchases: [refunded], returned: { o1: [returned('i1', 2)] }, complaints: { o1: ['i1'] } });
      expect((await service.verify(AUTHOR, PRODUCT, CUT_OFF)).verified).toBe(false);
    });

    it('does not count for complaint money on a line of another product', async () => {
      const { service } = fakes({ purchases: [refunded], complaints: { o1: ['other'] } });
      expect((await service.verify(AUTHOR, PRODUCT, CUT_OFF)).verified).toBe(false);
    });

    it('does not count while `returns` is absent, and an older paid order still does', async () => {
      const { service, returns } = fakes({
        purchases: [refunded, purchase('old', day(9), [['i3', 1]])],
        complaints: { o1: ['i1'] },
        returnsPresent: false,
      });
      expect(await service.verify(AUTHOR, PRODUCT, CUT_OFF)).toEqual({ verified: true, verifiedOrderId: 'old', returnsChecked: false });
      expect(returns).not.toHaveBeenCalled();
    });
  });

  it('with `returns` absent, never resolves it, counts nothing as returned and says so', async () => {
    const { service, returns } = fakes({ purchases: [purchase('o1', day(3), [['i1', 1]])], returnsPresent: false });
    expect(await service.verify(AUTHOR, PRODUCT, CUT_OFF)).toEqual({ verified: true, verifiedOrderId: 'o1', returnsChecked: false });
    expect(returns).not.toHaveBeenCalled();
  });

  it('with `returns` present, does not catch its refusal', async () => {
    const { service, returnsPort } = fakes({ purchases: [purchase('o1', day(3), [['i1', 1]])] });
    returnsPort.listReturnedQuantities.mockRejectedValueOnce(new Error('MODULE_DISABLED'));
    await expect(service.verify(AUTHOR, PRODUCT, CUT_OFF)).rejects.toThrow('MODULE_DISABLED');
  });

  it('does not call returns past the order that verifies', async () => {
    const { service, returnsPort } = fakes({
      purchases: [purchase('new', day(1), [['n1', 1]]), purchase('old', day(9), [['o1', 1]])],
    });
    await service.verify(AUTHOR, PRODUCT, CUT_OFF);
    expect(returnsPort.listReturnedQuantities.mock.calls).toEqual([['new']]);
  });
});

// --- T035c: the case table, generated from PRODUCT_REVIEW_VERIFICATION_RULE ------------------------

/**
 * One order as the world holds it. The fake `orders` port below answers exactly what
 * `OrderReadPort.listPurchasesOfProductForCustomer` promises in its contract — not cancelled, `paid`
 * or `deferred`, the buyer's own or, with `orders.view_organization`, a colleague's, placed by the
 * cut-off — so each term below is exercised through the same two answers the service composes in
 * production. An order refunded as a whole is answered marked. `orders`' own tests hold that the real port keeps that promise (T035).
 */
interface WorldOrder {
  readonly id: string;
  readonly status: 'completed' | 'cancelled';
  readonly paymentStatus: 'paid' | 'deferred' | 'awaiting_payment' | 'failed' | 'refunded';
  readonly placedBy: 'self' | 'colleague';
  readonly units: number;
  readonly returnedUnits: number;
  /** A complaint settled with money, in part or in full (`listPriceReductions`). */
  readonly priceReduction?: boolean;
}

interface Scenario {
  readonly orders: readonly WorldOrder[];
  readonly viewOrganization: boolean;
}

const ORDER: WorldOrder = { id: 'o1', status: 'completed', paymentStatus: 'paid', placedBy: 'self', units: 2, returnedUnits: 0 };

const EXCLUDES: Record<(typeof PRODUCT_REVIEW_VERIFICATION_RULE.excludes)[number], Scenario> = {
  awaiting_payment: { orders: [{ ...ORDER, paymentStatus: 'awaiting_payment' }], viewOrganization: false },
  payment_failed: { orders: [{ ...ORDER, paymentStatus: 'failed' }], viewOrganization: false },
  cancelled: { orders: [{ ...ORDER, status: 'cancelled' }], viewOrganization: false },
  refunded_in_full: { orders: [{ ...ORDER, paymentStatus: 'refunded' }], viewOrganization: false },
  returned_in_full: { orders: [{ ...ORDER, returnedUnits: 2 }], viewOrganization: false },
};

const KEEPS: Record<(typeof PRODUCT_REVIEW_VERIFICATION_RULE.keeps)[number], Scenario> = {
  deferred_payment: { orders: [{ ...ORDER, paymentStatus: 'deferred' }], viewOrganization: false },
  organisation_order: { orders: [{ ...ORDER, placedBy: 'colleague' }], viewOrganization: true },
  complaint_money_goods_kept: { orders: [{ ...ORDER, priceReduction: true }], viewOrganization: false },
  partial_return: { orders: [{ ...ORDER, returnedUnits: 1 }], viewOrganization: false },
};

function world(scenario: Scenario) {
  const visible = scenario.orders.filter(
    (order) =>
      order.status !== 'cancelled' &&
      ['paid', 'deferred', 'refunded'].includes(order.paymentStatus) &&
      (order.placedBy === 'self' || scenario.viewOrganization),
  );
  return fakes({
    purchases: visible.map((order) => purchase(order.id, day(2), [[`${order.id}-line`, order.units]], order.paymentStatus === 'refunded')),
    complaints: Object.fromEntries(
      scenario.orders.filter((order) => order.priceReduction).map((order) => [order.id, [`${order.id}-line`]]),
    ),
    returned: Object.fromEntries(
      scenario.orders
        .filter((order) => order.returnedUnits > 0)
        .map((order) => [order.id, [returned(`${order.id}-line`, order.returnedUnits)]]),
    ),
  });
}

describe('PRODUCT_REVIEW_VERIFICATION_RULE, term by term', () => {
  it('every term has its case here, and every case is a term of the rule', () => {
    expect(Object.keys(EXCLUDES).sort()).toEqual([...PRODUCT_REVIEW_VERIFICATION_RULE.excludes].sort());
    expect(Object.keys(KEEPS).sort()).toEqual([...PRODUCT_REVIEW_VERIFICATION_RULE.keeps].sort());
  });

  describe.each(PRODUCT_REVIEW_VERIFICATION_RULE.excludes)('excludes: %s', (term) => {
    it('removes or withholds the badge', async () => {
      const scenario = EXCLUDES[term];
      expect(scenario, `no case for "${term}"`).toBeDefined();
      const { service } = world(scenario);
      expect((await service.verify(AUTHOR, PRODUCT, CUT_OFF)).verified).toBe(false);
    });
  });

  describe.each(PRODUCT_REVIEW_VERIFICATION_RULE.keeps)('keeps: %s', (term) => {
    it('keeps or grants the badge', async () => {
      const scenario = KEEPS[term];
      expect(scenario, `no case for "${term}"`).toBeDefined();
      const { service, returnsPort } = world(scenario);
      expect(await service.verify(AUTHOR, PRODUCT, CUT_OFF)).toMatchObject({ verified: true, verifiedOrderId: 'o1' });
      expect(returnsPort.listPriceReductions).not.toHaveBeenCalled();
    });
  });
});
