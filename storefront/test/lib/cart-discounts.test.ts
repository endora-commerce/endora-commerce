import { describe, expect, it } from 'vitest';
import { cartDiscounts } from '../../lib/cart-discounts';

const currency = 'PLN';
const automatic = { promotionId: 'p1', couponId: null, code: null, amount: 8.79, currency };
const second = { ...automatic, promotionId: 'p3', amount: 1.02 };
const coupon = { promotionId: 'p2', couponId: 'c2', code: 'SAVE10', amount: 10.1, currency };

describe('cartDiscounts (#4015)', () => {
  it('takes promotions without a code for no coupon, and adds them up', () => {
    const discount = { code: null, amount: 9.81, currency };
    expect(cartDiscounts({ discount, appliedPromotions: [automatic, second] })).toEqual({
      coupon: null,
      promotion: { amount: 9.81, currency },
      total: discount,
    });
  });

  it('gives the coupon what it takes off alone, and the whole to no code', () => {
    const discount = { code: 'SAVE10', amount: 19.91, currency };
    expect(cartDiscounts({ discount, appliedPromotions: [automatic, coupon, second] })).toEqual({
      coupon: { code: 'SAVE10', amount: 10.1, currency },
      promotion: { amount: 9.81, currency },
      total: { code: null, amount: 19.91, currency },
    });
  });

  it('keeps the code on a discount that is the coupon alone', () => {
    const discount = { code: 'SAVE10', amount: 10.1, currency };
    expect(cartDiscounts({ discount, appliedPromotions: [coupon] })).toEqual({ coupon: discount, promotion: null, total: discount });
  });

  it('keeps a coupon that takes nothing off', () => {
    const discount = { code: 'SHIPFREE', amount: 8.79, currency };
    expect(cartDiscounts({ discount, appliedPromotions: [automatic] }).coupon).toEqual({ code: 'SHIPFREE', amount: 0, currency });
  });

  it('gives the coupon the whole discount where the backend does not say which promotion had the code', () => {
    const { code: _code, ...older } = automatic;
    const discount = { code: 'SAVE10', amount: 18.89, currency };
    expect(cartDiscounts({ discount, appliedPromotions: [older] })).toEqual({ coupon: discount, promotion: null, total: discount });
  });

  it('has nothing for a cart without a discount', () => {
    expect(cartDiscounts({ discount: null })).toEqual({ coupon: null, promotion: null, total: null });
  });
});
