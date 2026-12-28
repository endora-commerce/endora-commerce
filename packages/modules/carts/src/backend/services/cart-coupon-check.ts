import type {
  CatalogProductReadPort,
  CatalogProductRecord,
  CouponDropReason,
  ProductTaxRateResolver,
  PromotionCodePort,
} from '@endora-commerce/contracts';
import type { Cart } from '../entities/cart.entity.js';
import type { CartItem } from '../entities/cart-item.entity.js';
import { cartGoodsGross, cartShortfall } from './cart-money.js';

/** What the check reads of a cart. */
export type CouponCheckedCart = Pick<Cart, 'appliedPromotionCode'> &
  Partial<Pick<Cart, 'organizationId' | 'buyingForTerms' | 'buyingForOrganizationId'>>;

/** What it reads of a line. */
export type CouponCheckedLine = Pick<CartItem, 'id' | 'productId' | 'unitPrice' | 'quantity'>;

/** A coupon the system took off a cart, and why. */
export interface DroppedCoupon {
  readonly code: string;
  readonly reason: CouponDropReason;
}

/**
 * Whether the coupon stored on a cart still counts: it exists, it is within its
 * dates, and the cart reaches its minimum spend. The one statement of the rule,
 * asked by the cart read, by the approver's decision and by placement, so an
 * order is stopped by what the cart page would show.
 */
export class CartCouponCheck {
  constructor(
    private readonly promotionCodes: PromotionCodePort,
    /** Each product class' VAT rate for the buyer: the minimum spend compares the gross (issue #1396). */
    private readonly taxRates: ProductTaxRateResolver,
    private readonly catalogProducts: Pick<CatalogProductReadPort, 'findByIds'>,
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
    const promotion = await this.promotionCodes.resolveByCode(code);
    if (!promotion) return { code, reason: 'invalid_code' };

    const now = new Date();
    if ((promotion.validFrom && now < promotion.validFrom) || (promotion.validUntil && now > promotion.validUntil)) {
      return { code, reason: 'expired' };
    }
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
    organizationId:
      cart.buyingForTerms === 'payer' && cart.buyingForOrganizationId
        ? cart.buyingForOrganizationId
        : (cart.organizationId ?? null),
    productTypes: items.map(typeOfLine),
  });
  return new Map(items.map((item) => [item.id, rates.get(typeOfLine(item)) ?? 0]));
}
