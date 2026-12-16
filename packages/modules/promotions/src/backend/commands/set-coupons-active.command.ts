import type { Command } from '@endora-commerce/platform/commands';
import { PromotionCoupon } from '../entities/promotion-coupon.entity.js';

/**
 * `coupon.set_active_bulk` — an operator switches a selection of a
 * promotion's coupons on or off (issue #2474, Constitution XIII; the write
 * `CouponService.setActiveBulk` made by hand with a co-transactional audit row
 * until then).
 *
 * **One Command for the batch**, recorded against the **promotion**
 * (`objectType: 'promotion'`, `objectId` the promotion's id), as that row
 * always was: one entry per selection, with the flag and the number of coupons
 * it changed as its after-state — not one entry per coupon, which would turn a
 * selection of up to 100 000 coupons into as many entries. A coupon is a
 * platform-global record (`specs/conventions/audit-state.md` §5).
 *
 * The lookup is scoped to the promotion, so an id from another promotion is
 * never flipped and is not counted. The result is the number of coupons the
 * selection matched. Not hookable, and not reversible.
 */
export function makeSetCouponsActiveCommand(params: {
  promotionId: string;
  couponIds: readonly string[];
  isActive: boolean;
}): Command<number> {
  const { promotionId, couponIds, isActive } = params;
  return {
    action: 'coupon.set_active_bulk',
    objectType: 'promotion',
    objectId: promotionId,
    run: async ({ em }) => {
      const coupons = await em.find(PromotionCoupon, { id: { $in: [...couponIds] }, promotionId });
      for (const coupon of coupons) coupon.isActive = isActive;
      await em.flush();
      return { result: coupons.length, before: null, after: { isActive, count: coupons.length } };
    },
  };
}
