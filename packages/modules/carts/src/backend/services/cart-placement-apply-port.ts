import { unitPriceHalfUp, isUuidShape } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CartApprovalStatus,
  CartCustomerContext,
  CartReadPort,
  CartWithItems,
  CatalogProductReadPort,
} from '@endora-commerce/contracts';
import { CartNoLongerOpen } from '../commands/cart-line.commands.js';
import { lockCart } from '../commands/cart-row-lock.js';
import { Cart } from '../entities/cart.entity.js';
import { CartItem } from '../entities/cart-item.entity.js';
import type {
  CartApprovalJudgement,
  CartLinePriceDrift,
  CartPlacementApplyPort,
  CartUnusableCoupon,
} from '../../ports/index.js';
import { toCartItemRecord, toCartRecord } from './cart-read-port.js';
import { agreementOf, currentCartLinePrices, storedPriceDiffers, storeLinePrices, type CartLineAgreement, type CartLinePricing } from './cart-line-pricing.js';
import { CartAlreadyOrdered, CartChangedWhileOrdering, changedCart, changedLine, moveToNextCart } from './cart-placement-changes.js';
import { discardWorkingBasketOn } from './working-basket.js';
import { basketAwaitsApproval, type CartApprovalPolicyReads } from './cart-approval-policy.js';
import { approvedContentsFingerprint } from './cart-approval-contents.js';
import type { CartCouponCheck } from './cart-coupon-check.js';
import type { CartApprovalLimitService } from './cart-approval-limit-service.js';
import type { AutomaticCartApproval } from './cart-approval-valuation.js';
import type { CartApprovalService } from './cart-approval-service.js';
import { stageCartHistory } from './cart-audit-service.js';
import { CONNECTIONS_HELD, ConnectionTurns } from './connection-turns.js';

/**
 * `cartPlacementApplyPort` — the basket half of order placement, run on the
 * caller's `EntityManager` (feature 080, T048; D-169).
 *
 * `orders` held `Cart` and `CartItem` itself until T048: `placeOrder` read the
 * basket on its own transaction, built the order out of it, and ended by
 * deleting the lines, moving the cart to `completed` and stamping
 * `completed_order_id` — four statements against this module's two tables,
 * written by a module that owns neither. D-168 leaves a packaged `carts` no
 * entity class for `orders` to name, so the reach had to go before this module
 * moves.
 *
 * **The transaction is unchanged, and that is the point of the conversion.**
 * The read and the completion still run on placement's own `EntityManager`;
 * `carts_completed_order_fk` is untouched; a placement that fails still leaves
 * the basket exactly as the buyer left it, which
 * `test/integration/orders/place-order-failure-preserves-cart.test.ts` asserts
 * and which a port opening its own transaction could not deliver. What changed
 * is that the statements are written by the module that owns the tables, and
 * what crosses the boundary is `CartWithItems` — published records — instead of
 * two managed entities the consumer could move any column of (D-77's first
 * narrowing).
 *
 * The port's own doc block, in `../ports/index.ts`, states the constraint and
 * why the read takes an `EntityManager` where `CartReadPort.findActiveForCustomer`
 * does not.
 */
export class CartPlacementApplyService implements CartPlacementApplyPort {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** The same pricing chain `CartService` stores a line's price from. */
    private readonly linePricing: CartLinePricing,
    private readonly catalogProducts: CatalogProductReadPort,
    /** Issue #648 — the reads the cart-approval policy is judged from. */
    private readonly approvalPolicy: CartApprovalPolicyReads,
    /**
     * Writes a stored price brought up to date together with the return to the
     * approver it causes ({@link refreshLinePrices}): the price is part of what an approval
     * covers.
     */
    private readonly approval?: Pick<CartApprovalService, 'writeSystemChange' | 'dropCoupon'>,
    /** Whether an approved basket's coupon still counts; without it the amount approved is another. */
    private readonly couponCheck?: Pick<CartCouponCheck, 'dropped'>,
    /** Whether the Organization's approval limit covers the basket (`specs/225-cart-approval-limit/`). */
    private readonly approvalLimit?: Pick<CartApprovalLimitService, 'approvalWithin'>,
    /** The process's one queue, shared with the conversions of a cart. */
    private readonly turns: ConnectionTurns = new ConnectionTurns(),
  ) {}

  inTurn<T>(place: () => Promise<T>): Promise<T> {
    return this.turns.run(CONNECTIONS_HELD.placement, place);
  }

  async awaitsApproval(
    input: Parameters<CartPlacementApplyPort['awaitsApproval']>[0],
    em?: EntityManager,
  ): Promise<boolean> {
    return (await this.judgeApproval(input, em ?? this.emFactory())).awaits;
  }

  async judgeApproval(
    input: Parameters<CartPlacementApplyPort['judgeApproval']>[0],
    em: EntityManager,
  ): Promise<CartApprovalJudgement> {
    const approvedContentsCurrent =
      input.cart.approvalStatus === 'approved' && (await this.#approvedContentsCurrent(em, input.cart.id));
    let automatic: AutomaticCartApproval | null = null;
    const awaits = await basketAwaitsApproval(this.approvalPolicy, {
      cart: { customerAccountId: input.cart.customerAccountId, approvalStatus: input.cart.approvalStatus },
      organizationId: input.organizationId,
      ...(input.organizationRoleId !== undefined ? { organizationRoleId: input.organizationRoleId } : {}),
      approvedContentsCurrent,
      withinLimit: async () => {
        const { id } = input.cart;
        const cart = this.approvalLimit && id && isUuidShape(id) ? await em.findOne(Cart, { id }) : null;
        automatic = cart && (await this.approvalLimit!.approvalWithin(em, cart));
        return automatic !== null;
      },
    });
    return { awaits, automatic };
  }

  /**
   * Whether the basket is `approved`, still answers the fingerprint its
   * approval stored, and its coupon still counts: without it the buyer would
   * pay more than was approved. A basket with no fingerprint — approved before the
   * fingerprint was recorded — answers `false`, as does an id that names no
   * basket: neither can be matched to what was approved.
   */
  async #approvedContentsCurrent(em: EntityManager, cartId: string | undefined): Promise<boolean> {
    if (!cartId || !isUuidShape(cartId)) return false;
    const cart = await em.findOne(Cart, { id: cartId });
    if (!cart || cart.approvalStatus !== 'approved' || !cart.approvedContentsFingerprint) return false;
    const items = await em.find(CartItem, { cartId: cart.id });
    if (approvedContentsFingerprint(cart, items) !== cart.approvedContentsFingerprint) return false;
    return !(await this.couponCheck?.dropped(cart, items));
  }

  async unusableCoupon(em: EntityManager, input: { cartId: string }): Promise<CartUnusableCoupon | null> {
    const cart = await em.findOne(Cart, { id: input.cartId });
    if (!cart || !this.couponCheck) return null;
    return this.couponCheck.dropped(cart, await em.find(CartItem, { cartId: cart.id }));
  }

  async dropUnusableCoupon(input: {
    cartId: string;
  }): Promise<(CartUnusableCoupon & { approvalStatus: CartApprovalStatus }) | null> {
    const em = this.emFactory();
    const cart = await em.findOne(Cart, { id: input.cartId });
    if (!cart?.customerAccountId || !this.approval || !this.couponCheck) return null;
    const coupon = await this.couponCheck.dropped(cart, await em.find(CartItem, { cartId: cart.id }));
    if (!coupon) return null;
    const written = await this.approval.dropCoupon({
      cartId: cart.id,
      customerAccountId: cart.customerAccountId,
      coupon,
      wait: true,
    });
    return written && { ...coupon, approvalStatus: written.approvalStatus };
  }

  async readActiveForPlacement(
    em: EntityManager,
    ctx: CartCustomerContext,
  ): Promise<CartWithItems | null> {
    // The same conditional org predicate `CartReadService` applies, and for the
    // same reason: `carts.organization_id` is nullable for a customer account
    // that has none, so a caller with no organisation must not be narrowed out
    // of its own basket. `Cart` is `@CustomerScoped`, so the tenant guard is on
    // the customer either way.
    //
    // The basket is the one of the channel the order is placed on
    // (`specs/154-sales-channel-access/`, contracts/basket-attribution.md §4):
    // a customer holds one per channel, and another store's basket is not this
    // order's.
    const cart = await em.findOne(Cart, {
      customerAccountId: ctx.customerAccountId,
      ...(ctx.organizationId === null ? {} : { organizationId: ctx.organizationId }),
      salesChannelId: ctx.salesChannelId,
      status: 'active',
    });
    if (!cart) return null;
    // In the basket's own order — `CartReadService`'s. The order's lines are
    // numbered in it, and a quote's or an administrator's grouping is laid over
    // it (feature 159, research N-31); unordered, it was the heap's order.
    const items = await em.find(CartItem, { cartId: cart.id }, { orderBy: { createdAt: 'asc', id: 'asc' } });
    return { cart: toCartRecord(cart), items: items.map(toCartItemRecord) };
  }

  async readWorkingForPlacement(
    em: EntityManager,
    ctx: CartCustomerContext & { cartId: string },
  ): Promise<CartWithItems | null> {
    // Issue #169 — the working basket the caller created for this order: the
    // customer's, on the order's channel, and still `working`. Anything else —
    // the active basket's id among them — is no basket to place from.
    const cart = await em.findOne(Cart, {
      id: ctx.cartId,
      customerAccountId: ctx.customerAccountId,
      ...(ctx.organizationId === null ? {} : { organizationId: ctx.organizationId }),
      salesChannelId: ctx.salesChannelId,
      status: 'working',
    });
    if (!cart) return null;
    const items = await em.find(CartItem, { cartId: cart.id }, { orderBy: { createdAt: 'asc', id: 'asc' } });
    return { cart: toCartRecord(cart), items: items.map(toCartItemRecord) };
  }

  async discardWorkingBasket(input: { cartId: string; customerAccountId: string }): Promise<void> {
    await discardWorkingBasketOn(this.emFactory(), input);
  }

  async closeForOrder(
    em: EntityManager,
    input: Parameters<CartPlacementApplyPort['closeForOrder']>[1],
  ): Promise<void> {
    const { cart: judged, items: judgedItems } = input.judged;
    // Read again: the manager still holds the rows placement read at its start.
    const cart = await lockCart(em, { id: judged.id }, { refresh: true });
    // A cart is `completed` by a quote request too, and that is no order.
    if (cart?.completedOrderId) throw new CartAlreadyOrdered(cart.id);
    if (!cart || changedCart(judged, toCartRecord(cart))) throw new CartChangedWhileOrdering(judged.id);
    const items = await em.find(
      CartItem,
      { cartId: cart.id },
      { orderBy: { createdAt: 'asc', id: 'asc' }, refresh: true },
    );
    const held = new Map(items.map((item) => [item.id, item]));
    for (const line of judgedItems) {
      const now = held.get(line.id);
      if (!now || changedLine(line, toCartItemRecord(now))) throw new CartChangedWhileOrdering(cart.id);
      held.delete(line.id);
    }
    const added = [...held.values()];
    // A working basket holds one order's lines and is followed by no next cart.
    if (added.length > 0 && cart.status !== 'active') throw new CartChangedWhileOrdering(cart.id);

    if (input.automaticApproval) {
      const { limit, amount, currency } = input.automaticApproval;
      stageCartHistory(em, {
        cartId: cart.id,
        actorType: 'system',
        action: 'approval_auto_granted',
        metadata: { limit, amount, currency },
      });
    }
    // command-coverage-ignore: `orders` audits the placement as one operation (see `completeCart`).
    await em.nativeDelete(CartItem, { id: { $in: judgedItems.map((line) => line.id) } });
    await completeCart(em, cart, input.orderId);
    // After the flush: a customer holds one active cart per channel.
    if (added.length > 0) await moveToNextCart(em, cart, added);
  }

  async completeForOrder(
    em: EntityManager,
    input: { cartId: string; orderId: string },
  ): Promise<void> {
    if (!isUuidShape(input.cartId)) return;
    const cart = await em.findOne(Cart, { id: input.cartId });
    if (!cart) return;
    // command-coverage-ignore: `orders` audits the placement as one operation (see `completeCart`).
    await em.nativeDelete(CartItem, { cartId: cart.id });
    await completeCart(em, cart, input.orderId);
  }

  async findPriceDrift(
    em: EntityManager,
    input: { cartId: string; organizationId: string | null },
  ): Promise<CartLinePriceDrift[]> {
    const lines = await this.#currentPrices(em, input);
    return lines.filter((line) => line.differs).map((line) => line.drift);
  }

  async findSnapshotPriceDrift({ cart, items, organizationId }: Parameters<CartReadPort['findPriceDrift']>[0]): Promise<CartLinePriceDrift[]> {
    if (items.length === 0) return [];
    const lines = await this.#comparePrices(this.emFactory(), organizationId, cart, items, (item) => ({
      quantity: item.quoteSeededQuantity,
      unitPrice: item.agreedUnitPrice ?? null,
      currency: item.agreedCurrency ?? null,
    }));
    return lines.filter((line) => line.differs).map((line) => line.drift);
  }

  async refreshLinePrices(input: { cartId: string; organizationId: string | null }): Promise<void> {
    // command-coverage-ignore: brings the stored prices of the buyer's own
    // ephemeral basket up to date after a placement refused them — derived
    // working state, the same class as the quantity change that re-prices a
    // line; no order exists and no domain decision is recorded.
    const em = this.emFactory();
    const lines = await this.#currentPrices(em, input);
    const prices = new Map(
      lines.flatMap(({ item, differs, drift }) =>
        !differs || drift.currentUnitPrice === null || drift.currentCurrency === null
          ? []
          : [
              [
                item.id,
                {
                  unitPrice: drift.currentUnitPrice,
                  currency: drift.currentCurrency,
                  priceSource: drift.currentPriceSource ?? null,
                },
              ] as const,
            ],
      ),
    );
    if (prices.size === 0) return;
    // `false` where another request stored these prices meanwhile: its approver is asked once.
    const write = async (target: EntityManager): Promise<void | false> =>
      storeLinePrices(
        target === em ? lines.map(({ item }) => item) : await target.find(CartItem, { cartId: input.cartId }),
        prices,
      )
        ? undefined
        : false;
    // The approval covered the old prices: an approved basket goes back to its
    // approver, who is asked again, a submitted one to its buyer, in the transaction that writes
    // the new prices. The basket is read whole here — `#currentPrices` loads a few
    // columns only — so the approval columns are written from a full row.
    if (this.approval) {
      const cart = await em.findOne(Cart, { id: input.cartId }, { refresh: true });
      if (cart) {
        try {
          await this.approval.writeSystemChange(em, cart, cart.customerAccountId, { cause: 'prices_updated' }, write);
        } catch (err) {
          // An order was placed from the basket meanwhile: it holds no price to bring up to date.
          if (!(err instanceof CartNoLongerOpen)) throw err;
        }
        return;
      }
    }
    await write(em);
    await em.flush();
  }

  async #currentPrices(
    em: EntityManager,
    input: { cartId: string; organizationId: string | null },
  ): Promise<Array<{ item: CartItem; differs: boolean; drift: CartLinePriceDrift }>> {
    const items = await em.find(CartItem, { cartId: input.cartId });
    if (items.length === 0) return [];
    // Priced on the basket's own channel, the one it was priced on when its
    // lines were added — never the system default (contracts/basket-attribution.md
    // §2). The basket is read on this `em`, so the answer describes the row
    // placement holds.
    const cart = await em.findOneOrFail(
      Cart,
      { id: input.cartId },
      { fields: ['id', 'salesChannelId', 'customerAccountId', 'buyingForOrganizationId', 'buyingForTerms'] },
    );
    return this.#comparePrices(em, input.organizationId, cart, items, agreementOf);
  }

  async #comparePrices<T extends Pick<CartItem, 'id' | 'productId' | 'variantId' | 'quantity' | 'unitPrice' | 'currency'>>(
    em: EntityManager,
    organizationId: string | null,
    cart: Pick<Cart, 'id' | 'salesChannelId' | 'customerAccountId' | 'buyingForOrganizationId' | 'buyingForTerms'>,
    items: readonly T[],
    agreement: (item: T) => CartLineAgreement,
  ): Promise<Array<{ item: T; differs: boolean; drift: CartLinePriceDrift }>> {
    const { answers } = await currentCartLinePrices(
      { linePricing: this.linePricing, catalogProducts: this.catalogProducts },
      em,
      { organizationId, cart, items, agreement },
    );
    const out: Array<{ item: T; differs: boolean; drift: CartLinePriceDrift }> = [];
    for (const item of items) {
      const answer = answers.get(item.id) ?? null;
      const current = answer?.ok ? { unitPrice: answer.unitPrice, currency: answer.currency } : null;
      out.push({
        item,
        differs: storedPriceDiffers({ unitPrice: item.unitPrice, currency: item.currency }, current),
        drift: {
          cartItemId: item.id,
          productId: item.productId,
          variantId: item.variantId ?? null,
          quantity: item.quantity,
          storedUnitPrice: unitPriceHalfUp(item.unitPrice),
          storedCurrency: item.currency,
          currentUnitPrice: current?.unitPrice ?? null,
          currentCurrency: current?.currency ?? null,
          currentPriceSource: answer?.ok ? answer.priceSource : null,
        },
      });
    }
    return out;
  }
}

/** Ends the life of a cart an order was placed from, and flushes. */
async function completeCart(em: EntityManager, cart: Cart, orderId: string): Promise<void> {
  // command-coverage-ignore: the basket half of an order placement, inside
  // the caller's transaction. `orders` audits the placement as one operation
  // through its own Command; a second audit entry for the basket the order
  // came from would record the same decision twice, and the cart is not an
  // auditable domain object in its own right — the same reasoning
  // `cartWritePort.replaceItemsForCustomer` carries.
  // Feature 027's renamed status vocabulary: the cart produced an order, so
  // its lifecycle terminates in `completed`.
  cart.status = 'completed';
  // Which order emptied this cart (D-94.1), held by `carts_completed_order_fk`.
  cart.completedOrderId = orderId;
  // `specs/182-related-payers/` T060 — the order now carries the payer and its terms.
  cart.buyingForOrganizationId = null;
  cart.buyingForTerms = null;
  // Always null on an authenticated checkout today, but cleared for the edge
  // case where a customer checks out from an anon-derived cart that still
  // carries the token.
  cart.anonymousCartToken = null;
  await em.flush();
}
