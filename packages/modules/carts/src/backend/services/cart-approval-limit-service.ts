import type { EntityManager } from '@mikro-orm/postgresql';
import {
  compareDecimals,
  type CartApprovalLimit as CartApprovalLimitValue,
  type CartApprovalLimitView,
  type CatalogProductReadPort,
  type ProductTaxRateResolver,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import {
  makeCartApprovalLimitSetCommand,
  type CartApprovalLimitSetter,
} from '../commands/cart-approval-limit-set.command.js';
import { CartApprovalLimit } from '../entities/cart-approval-limit.entity.js';
import { Cart } from '../entities/cart.entity.js';
import { CartItem } from '../entities/cart-item.entity.js';
import {
  valuedCartContents,
  type AutomaticCartApproval,
  type CartApprovalValuation,
  type ValuedCart,
} from './cart-approval-valuation.js';
import { cartLineTaxRates } from './cart-coupon-check.js';
import type { CartCouponService } from './cart-coupon-service.js';
import { agreementOf, currentCartLinePrices, type CartLinePricing } from './cart-line-pricing.js';
import { cartVatMoney } from './cart-money.js';

/** What {@link CartApprovalLimitService} values a cart from. */
export interface CartApprovalLimitReads {
  readonly linePricing: CartLinePricing;
  readonly catalogProducts: Pick<CatalogProductReadPort, 'findByIds'>;
  readonly taxRates: ProductTaxRateResolver;
  /** The promotions of the cart, as the cart read and the order apply them. */
  readonly promotions: Pick<CartCouponService, 'computeApplication'>;
}

/**
 * The approval limit of an Organization (`specs/225-cart-approval-limit/`): what it
 * is, setting it, and whether a cart is within it. Which carts are asked about is
 * `basketAwaitsApproval`'s (`cart-approval-policy.ts`).
 */
export class CartApprovalLimitService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly commandBus: Pick<CommandBus, 'run'>,
    private readonly reads: CartApprovalLimitReads,
  ) {}

  async view(organizationId: string): Promise<CartApprovalLimitView> {
    return viewOf(await this.#row(this.emFactory(), organizationId));
  }

  async set(input: {
    organizationId: string;
    limit: CartApprovalLimitValue | null;
    by: CartApprovalLimitSetter;
  }): Promise<CartApprovalLimitView> {
    return viewOf(await this.commandBus.run(makeCartApprovalLimitSetCommand(input)));
  }

  /**
   * The approval the limit of the cart's Organization gives the cart as it stands on
   * `em`, or `null`: there is no limit, a line has no price it may be ordered at, a
   * line is in another currency, or the goods come to more. The value is the net of
   * the goods after every discount, at the prices the lines may be ordered at now, so
   * a stored price that is out of date neither hides nor causes an approval.
   */
  async approvalWithin(
    em: EntityManager,
    cart: ValuedCart,
    lines?: readonly CartItem[],
  ): Promise<AutomaticCartApproval | null> {
    const row = cart.organizationId ? await this.#row(em, cart.organizationId) : null;
    if (!row) return null;
    const items = lines ?? (await em.find(CartItem, { cartId: cart.id }));
    const amount = await this.#goodsNet(em, cart, items, row.currency);
    if (amount === null || compareDecimals(amount, row.amount) > 0) return null;
    return { limit: row.amount, amount, currency: row.currency };
  }

  /**
   * {@link approvalWithin} for the cart as a change by the system will leave it, read
   * on a manager of its own: the caller hands the answer to the Command that makes
   * the change, which uses it while the contents are still these.
   */
  async valuationOf(cartId: string, change: { readonly dropsCoupon: boolean }): Promise<CartApprovalValuation> {
    const em = this.emFactory();
    const stored = await em.findOne(Cart, { id: cartId });
    if (stored?.approvalStatus !== 'approved') return { contents: null, automatic: null };
    const items = await em.find(CartItem, { cartId });
    const cart: ValuedCart = {
      id: stored.id,
      organizationId: stored.organizationId ?? null,
      salesChannelId: stored.salesChannelId ?? null,
      customerAccountId: stored.customerAccountId ?? null,
      buyingForOrganizationId: stored.buyingForOrganizationId ?? null,
      buyingForTerms: stored.buyingForTerms ?? null,
      appliedPromotionCode: change.dropsCoupon ? null : (stored.appliedPromotionCode ?? null),
    };
    return { contents: valuedCartContents(cart, items), automatic: await this.approvalWithin(em, cart, items) };
  }

  /** The goods' net after the discount, or `null` when a line is not priced in `currency`. */
  async #goodsNet(
    em: EntityManager,
    cart: ValuedCart,
    items: readonly CartItem[],
    currency: string,
  ): Promise<string | null> {
    if (items.length === 0) return '0.00';
    const { answers, products } = await currentCartLinePrices(this.reads, em, {
      organizationId: cart.organizationId ?? null,
      cart,
      items,
      agreement: agreementOf,
    });
    const lines = [];
    for (const item of items) {
      const price = answers.get(item.id);
      if (!price?.ok || price.currency.toUpperCase() !== currency) return null;
      lines.push({
        id: item.id,
        productId: item.productId,
        variantId: item.variantId ?? null,
        quantity: item.quantity,
        unitPrice: price.unitPrice,
        currency: price.currency,
      });
    }
    const taxRates = await cartLineTaxRates(this.reads.taxRates, products, cart, items);
    const application = await this.reads.promotions.computeApplication(cart, lines, taxRates);
    return cartVatMoney(
      lines.map((line) => ({ ...line, taxRate: taxRates.get(line.id) ?? 0 })),
      application.discountTotal,
      application.lineDiscounts,
    ).grandTotalNet.toFixed(2);
  }

  #row(em: EntityManager, organizationId: string): Promise<CartApprovalLimit | null> {
    return em.findOne(CartApprovalLimit, { organizationId });
  }
}

function viewOf(row: CartApprovalLimit | null): CartApprovalLimitView {
  return {
    limit: row && { amount: Number(row.amount), currency: row.currency },
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}
