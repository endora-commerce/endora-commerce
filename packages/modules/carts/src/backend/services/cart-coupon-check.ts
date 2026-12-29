import type {
  CatalogProductReadPort,
  CatalogProductRecord,
  CouponDropReason,
  ProductTaxRateResolver,
  PromotionCodeBuyer,
  PromotionCodePort,
} from '@endora-commerce/contracts';
import type { Cart } from '../entities/cart.entity.js';
import type { CartItem } from '../entities/cart-item.entity.js';
import { cartGoodsGross, cartShortfall } from './cart-money.js';
import { resolvePromotionGroupId, type CustomerGroupPorts } from './customer-group-resolver.js';

/** What the check reads of a cart. */
export type CouponCheckedCart = Pick<Cart, 'appliedPromotionCode'> &
  Partial<Pick<Cart, 'organizationId' | 'customerAccountId' | 'salesChannelId' | 'buyingForTerms' | 'buyingForOrganizationId'>>;

/** What it reads of a line. */
export type CouponCheckedLine = Pick<CartItem, 'id' | 'productId' | 'unitPrice' | 'quantity'>;

/** A coupon the system took off a cart, and why. */
export interface DroppedCoupon {
  readonly code: string;
  readonly reason: CouponDropReason;
}

/** Who a cart's coupon is judged for: on a payer's commercial terms the payer, and always the cart's own account. */
export function couponBuyerOf(cart: Omit<CouponCheckedCart, 'appliedPromotionCode'>): PromotionCodeBuyer {
  return {
    organizationId:
      cart.buyingForTerms === 'payer' && cart.buyingForOrganizationId
        ? cart.buyingForOrganizationId
        : (cart.organizationId ?? null),
    customerAccountId: cart.customerAccountId ?? null,
    salesChannelId: cart.salesChannelId ?? null,
  };
}

/**
 * Whether the coupon stored on a cart still counts: it exists, it is within its
 * dates, it is meant for the buyer's organization and customer group, the
 * cart's sales channel offers it, no usage limit is used up, and the cart
 * reaches its minimum spend. A coupon that counts and gives nothing here,
 * because another promotion is better for the buyer, stays. The one statement of the rule,
 * asked by the cart read, by the approver's decision and by placement, so an
 * order is stopped by what the cart page would show.
 */
export class CartCouponCheck {
  constructor(
    private readonly promotionCodes: PromotionCodePort,
    /** Each product class' VAT rate for the buyer: the minimum spend compares the gross (issue #1396). */
    private readonly taxRates: ProductTaxRateResolver,
    private readonly catalogProducts: Pick<CatalogProductReadPort, 'findByIds'>,
    /** Who tells the buyer's customer group; asked only for a coupon meant for one group. */
    private readonly groups: CustomerGroupPorts,
  ) {}

  /**
   * The cart's coupon when it no longer counts, else `null`. `taxRates` is by cart item id: read here
   * when absent, and `null` when the caller could not read it.
   */
  async dropped(
    cart: CouponCheckedCart,
    items: readonly CouponCheckedLine[],
    taxRates?: ReadonlyMap<string, number> | null,
  ): Promise<DroppedCoupon | null> {
    const code = cart.appliedPromotionCode;
    if (!code) return null;
    const buyer = couponBuyerOf(cart);
    const promotion = await this.promotionCodes.resolveByCode(code, buyer);
    if (!promotion) return { code, reason: 'invalid_code' };

    const now = new Date();
    if ((promotion.validFrom && now < promotion.validFrom) || (promotion.validUntil && now > promotion.validUntil)) {
      return { code, reason: 'expired' };
    }
    if (promotion.organizationId && promotion.organizationId !== buyer.organizationId) {
      return { code, reason: 'wrong_organization' };
    }
    if (promotion.customerGroupId && promotion.customerGroupId !== (await resolvePromotionGroupId(this.groups, cart))) {
      return { code, reason: 'wrong_customer_group' };
    }
    if (promotion.refusal) return { code, reason: promotion.refusal };
    if (promotion.minCartSubtotal != null) {
      const rates = taxRates === undefined ? await this.#ratesOf(cart, items) : taxRates;
      // The rates could not be read: a coupon is not taken off on a figure nobody knows.
      if (rates === null) return null;
      if (cartShortfall(cartGoodsGross(items, rates), promotion.minCartSubtotal) !== null) {
        return { code, reason: 'below_min_spend' };
      }
    }
    return null;
  }

  async #ratesOf(cart: CouponCheckedCart, items: readonly CouponCheckedLine[]): Promise<Map<string, number>> {
    const products = await this.catalogProducts.findByIds([...new Set(items.map((item) => item.productId))]);
    return cartLineTaxRates(this.taxRates, products, cart, items);
  }
}

/** Each line's VAT rate as a fraction, by cart item id, on the terms the cart is bought on. */
export async function cartLineTaxRates(
  taxRates: ProductTaxRateResolver,
  products: ReadonlyArray<Pick<CatalogProductRecord, 'id' | 'type'>>,
  cart: Omit<CouponCheckedCart, 'appliedPromotionCode'>,
  items: ReadonlyArray<Pick<CartItem, 'id' | 'productId'>>,
): Promise<Map<string, number>> {
  const typeOf = new Map(products.map((product) => [product.id, product.type]));
  const typeOfLine = (item: Pick<CartItem, 'productId'>) => typeOf.get(item.productId) ?? ('simple' as const);
  const rates = await taxRates({
    organizationId: couponBuyerOf(cart).organizationId,
    productTypes: items.map(typeOfLine),
  });
  return new Map(items.map((item) => [item.id, rates.get(typeOfLine(item)) ?? 0]));
}
