import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CartSnapshot, CouponDropReason, PromotionApplication } from '@endora-commerce/contracts';
import { cartIsClosed } from '../commands/cart-line.commands.js';
import { Cart } from '../entities/cart.entity.js';
import { CartItem } from '../entities/cart-item.entity.js';
import type {
  CustomerAccountReadPort,
  OrganizationDetailsPort,
  PromotionApplyPort,
  PromotionCodePort,
} from '@endora-commerce/contracts';
import type { CartApprovalService } from './cart-approval-service.js';
import { couponBuyerOf, type CartCouponCheck, type DroppedCoupon } from './cart-coupon-check.js';
import { resolveCartCustomerGroupId } from './customer-group-resolver.js';
import { cartGoodsGross, cartShortfall } from './cart-money.js';

/**
 * Cart-level coupon application (feature 027 US2).
 *
 * Plumbs the buyer's coupon code through `PromotionService.applyToCart`:
 *   - `apply(cart, code)` writes the code on the cart and asks the
 *     promotion engine whether the named promotion would stick. If yes,
 *     the discount is reflected via the recomputed snapshot the caller
 *     returns to the buyer. If no, the cart's previous code (if any) is
 *     preserved and a typed `CouponApplyResult.dropped` is returned
 *     identifying the precise reason from the snapshot's eligibility
 *     filter.
 *   - `clear(cart)` removes the active code. Idempotent.
 *   - `reevaluateOnRead(cart, snapshot)` is called from the GET-cart
 *     read path. If a previously-applied code is no longer eligible
 *     (e.g. the cart fell below `min_cart_subtotal` after a line
 *     removal), the code is silently dropped and the caller can surface
 *     `couponDroppedThisRead` in the response.
 *
 * The service never mutates promotion rows — only `cart.applied_promotion_code`.
 */

export interface CouponApplyOk {
  outcome: 'applied';
  cart: Cart;
  appliedCode: string;
}

export interface CouponApplyDropped {
  outcome: 'dropped';
  reason: CouponDropReason;
  shortfall?: { amount: number; currency: string };
}

export type CouponApplyResult = CouponApplyOk | CouponApplyDropped;

export interface CouponReevaluateResult {
  /** When non-null, the read path should populate `couponDroppedThisRead`. */
  dropped: DroppedCoupon | null;
}

export class CartCouponService {
  /**
   * `approvalService` is optional — when wired, applying or clearing a
   * coupon withdraws an approval or a submission: the cart goes back to
   * `not_required` (issues #649 and #3633). Legacy compositions
   * without the approval surface omit it (re-arm is a no-op when absent).
   */
  constructor(
    private readonly emFactory: () => EntityManager,
    /** `promotions`' apply surface — the discount the engine computes. */
    private readonly promotionService: PromotionApplyPort,
    /**
     * `promotions`' code-resolution port (feature 075, Phase C). The
     * three-step lookup it replaces — legacy `promotions.code`, then
     * `promotion_coupons`, then the promotion behind the coupon, each filtered
     * on `isActive` — is that module's business, and this file reproduced it.
     */
    private readonly promotionCodes: PromotionCodePort,
    /**
     * Issue #177 — the two reads behind the buyer's effective customer group,
     * which every snapshot this service builds used to pass as a literal
     * `null`. A coupon or automatic promotion an operator restricted to a
     * group therefore matched nobody.
     */
    private readonly customerAccounts: CustomerAccountReadPort,
    private readonly organizations: OrganizationDetailsPort,
    /** Whether the stored code still counts; placement asks the same. */
    private readonly couponCheck: Pick<CartCouponCheck, 'dropped'>,
    private readonly approvalService?: CartApprovalService,
  ) {}

  /**
   * Stores the cart's code. A cart in approval moves back one step in the same
   * transaction (issue #649); a guest's basket has no approval to re-arm.
   */
  async #storeCode(em: EntityManager, managedCart: Cart, code: string | null): Promise<Cart> {
    // command-coverage-ignore: transient cart coupon state — the durable applied
    // promotion is captured on the order at checkout (audited there); the cart is
    // ephemeral pre-order working state. A cart in approval is written by a Command.
    const write = (_em: EntityManager, cart: Cart): void | false => {
      const same = (cart.appliedPromotionCode ?? null) === code;
      cart.appliedPromotionCode = code;
      cart.lastActivityAt = new Date();
      // The code the cart already has changes nothing to approve.
      return same ? false : undefined;
    };
    if (this.approvalService) {
      return this.approvalService.writeContents(em, managedCart, managedCart.customerAccountId, write);
    }
    write(em, managedCart);
    await em.flush();
    return managedCart;
  }

  /**
   * `specs/182-related-payers/` FR-112 — who the promotions are evaluated for: on a payer's
   * commercial terms the payer and its customer group, with no customer account (A-18);
   * otherwise the buyer and its effective group.
   */
  private async promotionBuyerOf(cart: Cart): Promise<{ organizationId: string | null; customerGroupId: string | null }> {
    if (cart.buyingForTerms === 'payer' && cart.buyingForOrganizationId) {
      const payer = await this.organizations.findById(cart.buyingForOrganizationId);
      return { organizationId: cart.buyingForOrganizationId, customerGroupId: payer?.customerGroupId ?? null };
    }
    return { organizationId: cart.organizationId ?? null, customerGroupId: await this.customerGroupIdFor(cart) };
  }

  /** The buyer's effective group: their own, else their Organization's. */
  private customerGroupIdFor(cart: Cart): Promise<string | null> {
    return resolveCartCustomerGroupId(
      { customerAccounts: this.customerAccounts, organizations: this.organizations },
      {
        customerAccountId: cart.customerAccountId ?? null,
        organizationId: cart.organizationId ?? null,
      },
    );
  }

  /**
   * Apply (or replace) the active coupon on the cart. Validates against
   * the promotion engine using the current cart contents.
   *
   * `code === null` clears any active coupon (use the `clear` alias for
   * readability — both are equivalent).
   *
   * Note: the cart passed in may have been loaded by a different
   * EntityManager fork. We re-load it on our own fork so the
   * `appliedPromotionCode` mutation flushes to the DB and the
   * caller's in-memory cart is also updated.
   *
   * `taxRates` is each line's VAT rate as a fraction, by cart item id, as the
   * read resolves them: the minimum spend compares the gross the buyer pays,
   * and its shortfall is a gross amount (issue #1396). Without them the lines
   * carry no VAT, as the engine reads them.
   */
  async apply(
    cart: Cart,
    code: string | null,
    taxRates?: ReadonlyMap<string, number> | null,
  ): Promise<CouponApplyResult> {
    if (code === null) {
      await this.clear(cart);
      return { outcome: 'applied', cart, appliedCode: '' };
    }

    const em = this.emFactory();
    const managedCart = await em.findOne(Cart, { id: cart.id });
    if (!managedCart) {
      return { outcome: 'dropped', reason: 'invalid_code' };
    }

    // Resolve the promotion row by code so we can build the reason-specific
    // drop response (the snapshot's eligibility filter inside applyToCart
    // is opaque to callers, so we re-implement the precondition checks
    // here for the reason mapping).
    const promotion = await this.promotionCodes.resolveByCode(code, couponBuyerOf(managedCart));
    if (!promotion) {
      return { outcome: 'dropped', reason: 'invalid_code' };
    }

    const now = new Date();
    if (promotion.validFrom && now < promotion.validFrom) {
      return { outcome: 'dropped', reason: 'expired' };
    }
    if (promotion.validUntil && now > promotion.validUntil) {
      return { outcome: 'dropped', reason: 'expired' };
    }
    const buyer = await this.promotionBuyerOf(managedCart);
    if (promotion.organizationId && promotion.organizationId !== buyer.organizationId) {
      return { outcome: 'dropped', reason: 'wrong_organization' };
    }
    if (promotion.refusal) return { outcome: 'dropped', reason: promotion.refusal };

    const items = await em.find(CartItem, { cartId: managedCart.id });
    const gross = cartGoodsGross(items, taxRates);
    const currency = items[0]?.currency ?? 'PLN';

    if (promotion.minCartSubtotal != null) {
      const shortfall = cartShortfall(gross, promotion.minCartSubtotal);
      if (shortfall !== null) {
        return {
          outcome: 'dropped',
          reason: 'below_min_spend',
          shortfall: { amount: shortfall, currency },
        };
      }
    }

    // Double-check via the promotion engine — this catches any criteria
    // we don't replicate here (e.g. attribute/category rules from
    // feature 012).
    const snapshot: CartSnapshot = {
      organizationId: buyer.organizationId,
      customerGroupId: buyer.customerGroupId,
      currency,
      lines: items.map((it) => {
        const taxRate = taxRates?.get(it.id);
        return {
          productId: it.productId,
          variantId: it.variantId ?? null,
          // Feature 012 / US8 category criteria — hydrated by the engine
          // when needed. Empty seed keeps the contract satisfied.
          categoryIds: [],
          quantity: it.quantity,
          unitPrice: { amount: Number(it.unitPrice), currency: it.currency },
          // Issue #1396 — the engine's minimum spend compares the gross too.
          ...(taxRate !== undefined ? { taxRate } : {}),
        };
      }),
      deliveryTotal: 0,
      promotionCode: code,
      salesChannelId: managedCart.salesChannelId ?? null,
      customerAccountId: managedCart.customerAccountId ?? null,
    };

    const application = await this.promotionService.applyToCart(snapshot);
    const stuck = application.appliedPromotions.some((ap) => ap.promotionId === promotion.promotionId);
    if (!stuck) {
      // Eligible by the local pre-checks but rejected by the engine's
      // criteria — bucket as `wrong_customer_group` since that's the
      // most common criterion we don't pre-check here. (The promotion
      // engine doesn't expose a typed reason, so this is the best
      // generic mapping.)
      return { outcome: 'dropped', reason: 'wrong_customer_group' };
    }

    const written = await this.#storeCode(em, managedCart, code);
    // Mirror the persisted mutation onto the caller's in-memory cart so
    // serializeCart in the route handler reflects it without re-reading.
    cart.appliedPromotionCode = code;
    cart.lastActivityAt = written.lastActivityAt;
    mirrorApproval(cart, written);
    return { outcome: 'applied', cart, appliedCode: code };
  }

  /**
   * Feature 045 — compute the promotion application for a cart on read, so
   * the serialized cart can show the real discount amount + per-promotion
   * breakdown (automatic action-based promotions plus any applied coupon).
   * Pure read — never mutates the cart.
   *
   * `taxRates` is each line's VAT rate as a fraction, by cart item id — the
   * rates the read resolved as placement does. A percent-off or free-unit
   * promotion computes on the gross the buyer pays (issue #1350), so without
   * them the figure is the net one and disagrees with the order's.
   */
  async computeApplication(
    cart: Cart,
    items: ReadonlyArray<Pick<CartItem, 'id' | 'productId' | 'variantId' | 'quantity' | 'unitPrice' | 'currency'>>,
    taxRates?: ReadonlyMap<string, number> | null,
  ): Promise<PromotionApplication> {
    const currency = items[0]?.currency ?? 'PLN';
    const buyer = await this.promotionBuyerOf(cart);
    const snapshot: CartSnapshot = {
      organizationId: buyer.organizationId,
      customerGroupId: buyer.customerGroupId,
      currency,
      lines: items.map((it) => {
        const taxRate = taxRates?.get(it.id);
        return {
          productId: it.productId,
          variantId: it.variantId ?? null,
          categoryIds: [],
          quantity: it.quantity,
          unitPrice: { amount: Number(it.unitPrice), currency: it.currency },
          ...(taxRate !== undefined ? { taxRate } : {}),
        };
      }),
      deliveryTotal: 0,
      promotionCode: cart.appliedPromotionCode ?? null,
      salesChannelId: cart.salesChannelId ?? null,
      // For the usage limits per customer, which placement counts for the account on a payer's terms too.
      customerAccountId: cart.customerAccountId ?? null,
    };
    return this.promotionService.applyToCart(snapshot);
  }

  async clear(cart: Cart): Promise<void> {
    if (cart.appliedPromotionCode === null) return;
    const em = this.emFactory();
    const managedCart = await em.findOne(Cart, { id: cart.id });
    if (!managedCart) return;
    const written = await this.#storeCode(em, managedCart, null);
    cart.appliedPromotionCode = null;
    cart.lastActivityAt = written.lastActivityAt;
    mirrorApproval(cart, written);
  }

  /**
   * Called from the GET-cart read path. If a previously-applied code is
   * no longer eligible (e.g. the cart fell below `min_cart_subtotal`),
   * drops it on the cart record, sends an approved cart back to its approver
   * and returns a typed result the caller can surface as
   * `couponDroppedThisRead` in the response.
   *
   * `taxRates` as in {@link apply}: the minimum spend compares the gross
   * (issue #1396).
   */
  async reevaluateOnRead(
    cart: Cart,
    items: CartItem[],
    taxRates?: ReadonlyMap<string, number> | null,
  ): Promise<CouponReevaluateResult> {
    const coupon = await this.couponCheck.dropped(cart, items, taxRates);
    return { dropped: coupon && (await this.#drop(cart, coupon)) };
  }

  /**
   * Stores the drop, on the cart read again and locked: the read that found the
   * code unusable may meet an order being placed from the cart, or a new code
   * being applied. A cart that is closed or gone, or that holds another code by
   * then, is left as it is, and nothing is reported as dropped. So is a cart
   * another request holds: a read does not wait for an order. An account's cart
   * in approval goes back one step with it (`makeCartCouponDropCommand`). The
   * drop is mirrored onto the caller's copy, which the read then shows.
   */
  async #drop(cart: Cart, coupon: DroppedCoupon): Promise<DroppedCoupon | null> {
    if (this.approvalService && cart.customerAccountId) {
      const written = await this.approvalService.dropCoupon({
        cartId: cart.id,
        customerAccountId: cart.customerAccountId,
        coupon,
        wait: false,
      });
      if (!written) return null;
      cart.appliedPromotionCode = null;
      mirrorApproval(cart, written);
      return coupon;
    }
    // command-coverage-ignore: transient cart coupon state (see #storeCode()).
    const dropped = await this.emFactory().transactional(async (tx) => {
      const row = await tx.findOne(Cart, { id: cart.id }, { lockMode: LockMode.PESSIMISTIC_PARTIAL_WRITE });
      if (!row || cartIsClosed(row) || row.appliedPromotionCode !== coupon.code) return false;
      row.appliedPromotionCode = null;
      await tx.flush();
      return true;
    });
    if (!dropped) return null;
    cart.appliedPromotionCode = null;
    return coupon;
  }
}

/** Keep the caller's in-memory cart in step with the re-armed approval. */
function mirrorApproval(cart: Cart, managedCart: Cart): void {
  cart.approvalStatus = managedCart.approvalStatus;
  cart.submittedForApprovalAt = managedCart.submittedForApprovalAt ?? null;
}
