import type { EntityManager } from '@mikro-orm/postgresql';
import type { PromotionCodeBuyer, PromotionCodePort, ResolvedPromotionCode } from '@endora-commerce/contracts';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { Promotion } from '../entities/promotion.entity.js';
import { PromotionCoupon } from '../entities/promotion-coupon.entity.js';
import { PromotionUsageService } from './promotion-usage-service.js';

/**
 * The coupon-resolution port `promotions` publishes (feature 075, Phase P).
 *
 * `carts` reaches both entity classes for exactly one question — "is this code
 * live, and which promotion is it?" — across a three-step lookup: the legacy
 * `promotions.code` column first, then the `promotion_coupons` table, then the
 * promotion behind the coupon, each filtered on `isActive`. That order and
 * those filters are this module's business, and reproducing them in `carts`
 * meant reproducing them correctly.
 *
 * The answer is a few fields rather than the thirty-column row, because they
 * are what the question needs: which promotion, and — when the buyer may not
 * use it — why not. The four eligibility fields joined the record in feature
 * 075's `carts` cut; without them the caller could only answer `invalid_code`
 * where it answers `expired`, `wrong_organization` and `below_min_spend`.
 */
export class PromotionCodeService implements PromotionCodePort {
  readonly #usage: PromotionUsageService;

  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly membership: Pick<SalesChannelMembershipPort, 'filterEntityIdsInChannel'>,
  ) {
    this.#usage = new PromotionUsageService(emFactory);
  }

  async resolveByCode(code: string, buyer?: PromotionCodeBuyer): Promise<ResolvedPromotionCode | null> {
    const em = this.emFactory();

    // Legacy inline code on the promotion itself.
    const legacy = await em.findOne(Promotion, { code, isActive: true });
    if (legacy) {
      // The same code may have a coupon row of its own; its usage is then counted under that row's scope.
      const row = buyer ? await em.findOne(PromotionCoupon, { code, promotionId: legacy.id, isActive: true }) : null;
      return this.#answer(legacy, row, buyer, null);
    }

    const coupon = await em.findOne(PromotionCoupon, { code, isActive: true });
    if (!coupon) return null;

    // A live coupon whose promotion is not live is not a live code. Answering
    // the coupon alone would let a cart accept a code that discounts nothing.
    const promotion = await em.findOne(Promotion, { id: coupon.promotionId, isActive: true });
    if (!promotion) return null;

    return this.#answer(promotion, coupon, buyer, coupon.id);
  }

  async #answer(
    promotion: Promotion,
    coupon: PromotionCoupon | null,
    buyer: PromotionCodeBuyer | undefined,
    couponId: string | null,
  ): Promise<ResolvedPromotionCode> {
    const resolved = toResolvedCode(promotion, couponId);
    return buyer ? { ...resolved, refusal: await this.#refusal(promotion, coupon, buyer) } : resolved;
  }

  async #refusal(
    promotion: Promotion,
    coupon: PromotionCoupon | null,
    buyer: PromotionCodeBuyer,
  ): Promise<'wrong_channel' | 'usage_limit_reached' | null> {
    if (buyer.salesChannelId) {
      const offered = await this.membership.filterEntityIdsInChannel(buyer.salesChannelId, 'promotion', [promotion.id]);
      if (offered.length === 0) return 'wrong_channel';
    }
    const exhausted = await this.#usage.filterExhausted([promotion], buyer, coupon);
    return exhausted.has(promotion.id) ? 'usage_limit_reached' : null;
  }
}

function toResolvedCode(promotion: Promotion, couponId: string | null): ResolvedPromotionCode {
  return {
    promotionId: promotion.id,
    couponId,
    name: promotion.name,
    isActive: true,
    validFrom: promotion.validFrom ?? null,
    validUntil: promotion.validUntil ?? null,
    organizationId: promotion.organizationId ?? null,
    customerGroupId: promotion.customerGroupId ?? null,
    minCartSubtotal: promotion.minCartSubtotal ?? null,
  };
}
