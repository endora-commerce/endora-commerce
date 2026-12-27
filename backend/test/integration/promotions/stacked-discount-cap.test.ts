import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { compareDecimals, decimalDifference, vatByRate, lineAmountHalfUp } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import type { PromotionService } from '../../../../packages/modules/promotions/src/backend/services/promotion-service.js';
import { promotionServiceFor } from '../../helpers/promotion-service.js';
import type { CartSnapshot, PromotionApplication } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { Promotion } from '../../helpers/package-entities.js';

/**
 * Issue #855 — can stacked promotions together take more than the buyer pays?
 *
 * Each action caps its own discount, and the engine clamps each action's delta
 * at the running gross. The invariant this suite holds is the combined one:
 * the goods part of `discountTotal` never exceeds the goods gross, the delivery
 * part never exceeds the delivery, so `goods gross + delivery − discountTotal`
 * (what `orderTotalsMoney` charges before the surcharge) is never below 0.
 *
 * Cart: 2 × 300.00 net at 23 % → goods gross 738.00, delivery 20.00.
 *
 * The cart is on a sales channel of this file's own and every promotion here is
 * bound to it alone, so an automatic promotion another file created (bound to
 * the default channel) never enters the result, and these never enter another
 * file's. Each test removes the promotions it created, by id.
 */

const PROD_A = '00000000-0000-4000-8000-000000000001';
const CAT_X = '00000000-0000-4000-8000-000000000010';
const GOODS_GROSS = '738.00';
const DELIVERY = 20;

let channelId: string;

function snapshot(overrides: Partial<CartSnapshot> = {}): CartSnapshot {
  return {
    organizationId: null,
    customerGroupId: null,
    currency: 'PLN',
    deliveryTotal: DELIVERY,
    promotionCode: null,
    salesChannelId: channelId,
    lines: [
      {
        productId: PROD_A,
        variantId: null,
        categoryIds: [CAT_X],
        quantity: 2,
        unitPrice: { amount: 300, currency: 'PLN' },
        taxRate: 0.23,
      },
    ],
    ...overrides,
  };
}

/** What `orderTotalsMoney` (master) charges for this application: goods gross + delivery − discount. */
function chargedFor(snap: CartSnapshot, result: PromotionApplication): string {
  const goods = vatByRate(
    snap.lines.map((l) => ({ net: lineAmountHalfUp(l.unitPrice.amount, l.quantity), rate: l.taxRate ?? 0 })),
    'fraction',
  ).gross;
  return decimalDifference(decimalDifference(goods, String(-snap.deliveryTotal)), String(result.discountTotal));
}

function expectWithinCap(snap: CartSnapshot, result: PromotionApplication): void {
  const deliveryTaken = snap.deliveryTotal - result.deliveryTotal;
  const goodsTaken = decimalDifference(String(result.discountTotal), String(deliveryTaken));
  // The goods part of the discount never exceeds the goods gross …
  expect(compareDecimals(goodsTaken, GOODS_GROSS), `goods discount ${goodsTaken} > ${GOODS_GROSS}`).toBeLessThanOrEqual(0);
  // … the sum of the applied amounts is the discount total …
  const appliedSum = result.appliedPromotions.reduce((a, p) => a + p.amount, 0);
  expect(appliedSum).toBeCloseTo(result.discountTotal, 2);
  // … and what the order would charge (before a surcharge) is never negative.
  expect(compareDecimals(chargedFor(snap, result), 0), `charged ${chargedFor(snap, result)}`).toBeGreaterThanOrEqual(0);
  expect(result.total).toBeGreaterThanOrEqual(0);
}

describe('PromotionService — stacked discounts never exceed what the buyer pays (issue #855)', () => {
  let h: BackendServerHandle;
  let svc: Pick<PromotionService, 'upsert' | 'applyToCart'>;
  let created: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const channel = em.create(SalesChannel, {
      code: 'stacked-discount-cap-855',
      name: { en: 'Stacked discount cap (#855)' },
      defaultLanguage: 'en-US',
      defaultCurrency: 'PLN',
      languages: ['en-US'],
      currencies: ['PLN'],
      active: true,
      systemDefault: false,
      version: 1,
    });
    await em.persist(channel).flush();
    channelId = channel.id;
    const service = promotionServiceFor(h);
    svc = {
      // Every promotion this file creates is bound to its channel alone.
      upsert: async (input) => {
        const row = await service.upsert(input);
        created.push(row.id);
        await h.salesChannels.membershipService.replaceChannelsForEntity('promotion', row.id, [channelId]);
        return row;
      },
      applyToCart: (snap) => service.applyToCart(snap),
    };
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  afterEach(async () => {
    if (created.length > 0) await h.em().nativeDelete(Promotion, { id: { $in: created } });
    created = [];
  });

  it('two amount_off_cart actions, each ≤ the gross, together > the gross', async () => {
    await svc.upsert({ name: 'A 500', priority: 20, action: { type: 'amount_off_cart', amount: 500, currency: 'PLN' }, rule: { kind: 'all' } });
    await svc.upsert({ name: 'B 500', priority: 10, action: { type: 'amount_off_cart', amount: 500, currency: 'PLN' }, rule: { kind: 'all' } });
    const snap = snapshot();
    const result = await svc.applyToCart(snap);
    expect(result.appliedPromotions).toHaveLength(2);
    expect(result.discountTotal).toBe(738);
    expectWithinCap(snap, result);
  });

  it('percentage_off_cart 80 % then amount_off_cart 500', async () => {
    await svc.upsert({ name: '80 %', priority: 20, action: { type: 'percentage_off_cart', percent: 80 }, rule: { kind: 'all' } });
    await svc.upsert({ name: '500', priority: 10, action: { type: 'amount_off_cart', amount: 500, currency: 'PLN' }, rule: { kind: 'all' } });
    const snap = snapshot();
    const result = await svc.applyToCart(snap);
    expectWithinCap(snap, result);
  });

  it('buy_x_units_amount_off then amount_off_cart', async () => {
    await svc.upsert({
      name: 'buy 2 get 600 off',
      priority: 20,
      action: { type: 'buy_x_units_amount_off', productId: PROD_A, buyUnits: 2, amount: 600, currency: 'PLN' },
      rule: { kind: 'all' },
    });
    await svc.upsert({ name: '500', priority: 10, action: { type: 'amount_off_cart', amount: 500, currency: 'PLN' }, rule: { kind: 'all' } });
    const snap = snapshot();
    const result = await svc.applyToCart(snap);
    expectWithinCap(snap, result);
  });

  it('an order discount does not eat into the delivery', async () => {
    await svc.upsert({ name: '1000', action: { type: 'amount_off_cart', amount: 1000, currency: 'PLN' }, rule: { kind: 'all' } });
    await svc.upsert({ name: '1000 again', action: { type: 'amount_off_cart', amount: 1000, currency: 'PLN' }, rule: { kind: 'all' } });
    const snap = snapshot();
    const result = await svc.applyToCart(snap);
    expect(result.deliveryTotal).toBe(DELIVERY);
    expect(result.total).toBe(DELIVERY);
    expectWithinCap(snap, result);
  });

  it('two legacy amount_off promotions, each ≤ the gross, together > the gross', async () => {
    await svc.upsert({ name: 'legacy A 500', priority: 20, kind: 'amount_off', value: 500, currency: 'PLN' });
    await svc.upsert({ name: 'legacy B 500', priority: 10, kind: 'amount_off', value: 500, currency: 'PLN' });
    const snap = snapshot();
    const result = await svc.applyToCart(snap);
    expectWithinCap(snap, result);
  });

  it('two legacy percentage_off promotions of 60 %', async () => {
    await svc.upsert({ name: 'legacy 60 % A', priority: 20, kind: 'percentage_off', value: 60 });
    await svc.upsert({ name: 'legacy 60 % B', priority: 10, kind: 'percentage_off', value: 60 });
    const snap = snapshot();
    const result = await svc.applyToCart(snap);
    expectWithinCap(snap, result);
  });

  it('an amount_off_cart action followed by a legacy amount_off', async () => {
    await svc.upsert({ name: 'action 500', priority: 20, action: { type: 'amount_off_cart', amount: 500, currency: 'PLN' }, rule: { kind: 'all' } });
    await svc.upsert({ name: 'legacy 500', priority: 10, kind: 'amount_off', value: 500, currency: 'PLN' });
    const snap = snapshot();
    const result = await svc.applyToCart(snap);
    expectWithinCap(snap, result);
  });

  it('a legacy coupon on top of an automatic action promotion', async () => {
    await svc.upsert({ name: 'auto 500', priority: 0, action: { type: 'amount_off_cart', amount: 500, currency: 'PLN' }, rule: { kind: 'all' } });
    await svc.upsert({ code: 'STACK500', name: 'coupon 500', priority: 0, kind: 'amount_off', value: 500, currency: 'PLN' });
    const snap = snapshot({ promotionCode: 'STACK500' });
    const result = await svc.applyToCart(snap);
    expect(result.appliedPromotions).toHaveLength(2);
    expectWithinCap(snap, result);
  });

  it('an action coupon on top of an automatic action promotion', async () => {
    await svc.upsert({ name: 'auto 500', priority: 0, action: { type: 'amount_off_cart', amount: 500, currency: 'PLN' }, rule: { kind: 'all' } });
    await svc.upsert({ code: 'ACT500', name: 'coupon 500', priority: 0, action: { type: 'amount_off_cart', amount: 500, currency: 'PLN' }, rule: { kind: 'all' } });
    const snap = snapshot({ promotionCode: 'ACT500' });
    const result = await svc.applyToCart(snap);
    expect(result.appliedPromotions).toHaveLength(2);
    expectWithinCap(snap, result);
  });
});
