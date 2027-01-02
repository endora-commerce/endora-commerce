import type { FilterQuery } from '@mikro-orm/postgresql';
import type { PromotionStatus } from '@endora-commerce/contracts';
import type { Promotion } from '../entities/promotion.entity.js';

/**
 * Where a promotion stands at `now` (issue #3990). The dates are read as `applyToCart` reads them: a
 * promotion applies at its exact start and at its exact end, and no longer a millisecond after it.
 */
export function promotionStatusAt(
  promotion: Pick<Promotion, 'isActive' | 'validFrom' | 'validUntil'>,
  now: Date,
  usedUp: boolean,
): PromotionStatus {
  if (!promotion.isActive) return 'off';
  if (promotion.validUntil && now > promotion.validUntil) return 'ended';
  if (promotion.validFrom && now < promotion.validFrom) return 'scheduled';
  return usedUp ? 'used_up' : 'active';
}

/** The same answers as a condition of the list; `usedUp` names the promotions whose total limit is reached. */
export function promotionStatusWhere(
  status: PromotionStatus,
  now: Date,
  usedUp: ReadonlySet<string>,
): FilterQuery<Promotion> {
  const ids = [...usedUp];
  const notEnded = { $or: [{ validUntil: null }, { validUntil: { $gte: now } }] };
  switch (status) {
    case 'off':
      return { isActive: false };
    case 'ended':
      return { isActive: true, validUntil: { $lt: now } };
    case 'scheduled':
      return { isActive: true, validFrom: { $gt: now }, $and: [notEnded] };
    case 'active':
    case 'used_up':
      return {
        isActive: true,
        id: status === 'active' ? { $nin: ids } : { $in: ids },
        $and: [notEnded, { $or: [{ validFrom: null }, { validFrom: { $lte: now } }] }],
      };
  }
}
