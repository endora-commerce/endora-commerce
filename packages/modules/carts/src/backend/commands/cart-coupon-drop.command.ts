import { LockMode } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import { Cart } from '../entities/cart.entity.js';
import type { CartApprovalValuation } from '../services/cart-approval-valuation.js';
import type { DroppedCoupon } from '../services/cart-coupon-check.js';
import { COUPON_DROPPED } from '../services/cart-approval-return.js';
import { cartIsClosed, makeCartApprovalReArmCommand } from './cart-line.commands.js';
import { lockCart } from './cart-row-lock.js';

/**
 * The system takes a coupon that no longer counts off a cart. The amount to pay
 * rises, so a cart in approval moves back one step with it: `approved` → `pending`, `pending` → `not_required`.
 * An approved cart the Organization's approval limit covers without the coupon needs no approval at all.
 * The coupon and its reason stay on the history row, which is where the buyer
 * and the approver are told from (`cart-approval-return.ts`).
 *
 * Judged on the cart read again and locked: one that is closed or gone, or holds
 * another code by then, is left as it is and answers `null`. `wait: false` does
 * the same for a cart another request holds: a read does not wait for an order.
 *
 * It is audited as `cart.approval_resubmission_required`; a cart in no approval
 * loses its coupon with no entry (transient working state).
 */
export function makeCartCouponDropCommand(input: {
  readonly cartId: string;
  readonly customerAccountId: string;
  readonly coupon: DroppedCoupon;
  readonly wait: boolean;
  /** The cart valued without its coupon ({@link makeCartApprovalReArmCommand}). */
  readonly valuation?: CartApprovalValuation | undefined;
}): Command<Cart | null> {
  const { cartId, coupon } = input;
  return {
    action: 'cart.approval_resubmission_required',
    objectType: 'cart',
    objectId: cartId,
    async run(ctx) {
      const cart = input.wait
        ? await lockCart(ctx.em, { id: cartId })
        : await ctx.em.findOne(Cart, { id: cartId }, { lockMode: LockMode.PESSIMISTIC_PARTIAL_WRITE });
      if (!cart || cartIsClosed(cart) || cart.appliedPromotionCode !== coupon.code) {
        return { result: null, skipAudit: true };
      }
      cart.appliedPromotionCode = null;
      const { result: row, ...entry } = await makeCartApprovalReArmCommand({
        cart,
        customerAccountId: input.customerAccountId,
        system: { cause: COUPON_DROPPED, ...coupon },
        valuation: input.valuation,
      }).run(ctx);
      return row ? { ...entry, result: cart } : { result: cart, skipAudit: true };
    },
  };
}
