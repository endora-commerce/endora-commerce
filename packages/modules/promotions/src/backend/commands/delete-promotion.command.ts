import { LockMode } from '@mikro-orm/core';
import type { PromotionDeleteHookData, PromotionDeleteOutbox } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { Promotion } from '../entities/promotion.entity.js';
import { PromotionCoupon } from '../entities/promotion-coupon.entity.js';

/**
 * There is no such promotion. Thrown inside the Command, so the bus stops
 * before the hooks: a `skipAudit` outcome would still run them, about a removal
 * that did not happen. `PromotionService.remove` answers it quietly.
 */
export class PromotionToDeleteMissingError extends Error {}

export interface DeletePromotionResult {
  /** The removed row, as it was. */
  readonly promotion: Promotion;
  /** How many coupons the database removed with it. */
  readonly couponCount: number;
}

/**
 * `promotion.delete` — an operator removes a promotion (issue #2474,
 * Constitution XIII; the write `PromotionService.remove` made by hand with a
 * co-transactional audit row until then).
 *
 * The audit state is what that row always recorded: the promotion's name and
 * code before the removal — a promotion is a platform-global record
 * (`specs/conventions/audit-state.md` §5).
 *
 * The row is locked before it is read, so of two removals at once the second
 * finds nothing, and no coupon can be added between the count and the removal.
 *
 * Hookable (`PROMOTION_HOOKABLE_ACTIONS.delete`, issue #1886); not reversible.
 */
export function makeDeletePromotionCommand(promotionId: string): Command<DeletePromotionResult> {
  const hookData = ({ promotion, couponCount }: DeletePromotionResult): PromotionDeleteHookData => ({
    promotionId,
    kind: promotion.kind ?? null,
    actionType: promotion.actionType ?? null,
    couponCount,
  });
  return {
    action: 'promotion.delete',
    objectType: 'promotion',
    objectId: promotionId,
    hookData,
    outboxData: (result): PromotionDeleteOutbox => ({ ...hookData(result) }),
    run: async ({ em }) => {
      const promotion = await em.findOne(Promotion, { id: promotionId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!promotion) throw new PromotionToDeleteMissingError(`Promotion ${promotionId} not found.`);
      const couponCount = await em.count(PromotionCoupon, { promotionId });
      const before = { name: promotion.name, code: promotion.code };
      em.remove(promotion);
      await em.flush();
      return { result: { promotion, couponCount }, before, after: null };
    },
  };
}
