import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CartBuyingFor,
  CartBuyingForResetReason,
  CartRepricingSummary,
  CatalogProductReadPort,
  PayerPolicySubject,
  RelatedPayerPolicyPort,
} from '@endora-commerce/contracts';
import { Cart } from '../entities/cart.entity.js';
import { CartItem } from '../entities/cart-item.entity.js';
import { agreementOf, storeLinePrices, type CartLinePricing, type StoredLinePrices } from './cart-line-pricing.js';
import { approvedContentsFingerprint } from './cart-approval-contents.js';
import { CartNoLongerOpen } from '../commands/cart-line.commands.js';
import type { CartApprovalService } from './cart-approval-service.js';

export interface CartBuyingForDeps {
  readonly emFactory: () => EntityManager;
  /** `related_payers`' policy, or `null` while it is absent (`degrades-without`). */
  readonly policy: () => RelatedPayerPolicyPort | null;
  readonly linePricing: Pick<CartLinePricing, 'contextFor' | 'orderablePrices'>;
  readonly catalogProducts: Pick<CatalogProductReadPort, 'findByIds'>;
  /** Drops the cart's recompute cache, so the next read prices in the new context. */
  readonly invalidate: (cartId: string) => Promise<void>;
  /**
   * Writes a change of payer or of line prices together with the approval re-arm it causes: the
   * payer and the prices are part of what an approval covers. Absent, no approval is touched.
   */
  readonly approval?: Pick<CartApprovalService, 'writeContents' | 'writeSystemChange'>;
}

/**
 * `specs/182-related-payers/` FR-110 to FR-116 — *Buying for*: whose commercial terms price a
 * cart. The link decides the terms (`relatedPayerPolicyPort`); this service records the choice on
 * the cart and reprices every stored line in the same operation, so what the cart stores is what
 * placement's drift check finds (`cart-placement-apply-port.ts`).
 *
 * The engine is named the **payer**, with no customer account (A-18): an X user's own customer
 * group never reaches Y's prices. The display mode stays the buyer's (RP-14), which
 * `CartLinePricing.contextFor` carries.
 *
 * Not a Command, unless the cart is in approval: the choice is the buyer's ephemeral working state
 * (the `refreshLinePrices` precedent); the order records the terms it was placed on (FR-117).
 */
export class CartBuyingForService {
  constructor(private readonly deps: CartBuyingForDeps) {}

  /** Sets (`payerOrganizationId`) or clears (`null`) the cart's *Buying for* (FR-110, FR-113). */
  async set(input: {
    cartId: string;
    subject: PayerPolicySubject;
    payerOrganizationId: string | null;
  }): Promise<{ buyingFor: CartBuyingFor | null; repricing: CartRepricingSummary }> {
    let next: CartBuyingFor | null = null;
    if (input.payerOrganizationId !== null) {
      const policy = this.deps.policy();
      if (!policy) throw new Error('[carts] Buying for a payer needs related_payers, which is absent.');
      // Throws `422 RELATED_PAYER_NOT_USABLE` before anything is written.
      const usable = await policy.assertUsable(input.subject, input.payerOrganizationId);
      next = { organizationId: usable.payerOrganizationId, name: usable.payerName, terms: usable.commercialTerms };
    }
    const em = this.deps.emFactory();
    const cart = await em.findOneOrFail(Cart, { id: input.cartId });
    const items = await em.find(CartItem, { cartId: cart.id });
    const payer: CartPayer = { buyingForOrganizationId: next?.organizationId ?? null, buyingForTerms: next?.terms ?? null };
    const { summary: repricing, prices } = await this.#reprice(em, cart, payer, items);
    // A payer or a price that changed is a change of what an approval covers; choosing the payer
    // the cart already has, at the prices it already holds, is not.
    const repriced = items.map((item) => ({ ...lineContents(item), ...prices.get(item.id) }));
    const changed = approvedContentsFingerprint(payer, repriced) !== approvedContentsFingerprint(cart, items);
    await this.#write(em, cart, items, { payer, prices }, changed ? input.subject.customerAccountId : null);
    await this.deps.invalidate(cart.id);
    // The promotions the switch adds and removes are the route's: the cart read's own answer
    // before and after (RP-19 b).
    return { buyingFor: next, repricing };
  }

  /**
   * FR-116 — on a cart read: a payer's-terms cart whose link is no longer usable, or no longer
   * on the payer's terms, returns to the buyer's own context and is repriced. Answers why, or
   * `null` when nothing changed. A buyer's-terms choice that stopped being usable is cleared too.
   */
  async resetIfUnusable(input: {
    cartId: string;
    subject: PayerPolicySubject;
  }): Promise<{
    reason: CartBuyingForResetReason;
    previousOrganizationId: string;
    /** The approval state the reset left the cart in, for a caller holding its own copy. */
    approvalStatus: Cart['approvalStatus'];
    submittedForApprovalAt: Date | null;
  } | null> {
    const em = this.deps.emFactory();
    const cart = await em.findOneOrFail(Cart, { id: input.cartId });
    const previous = cart.buyingForOrganizationId ?? null;
    if (previous === null) return null;
    const reason = await this.#unusableReason(input.subject, previous, cart.buyingForTerms ?? null);
    if (reason === null) return null;
    const payer: CartPayer = { buyingForOrganizationId: null, buyingForTerms: null };
    const items = await em.find(CartItem, { cartId: cart.id });
    const { prices } = await this.#reprice(em, cart, payer, items);
    // The payer an approval covered is gone: the basket goes back to its approver, who is asked
    // again, or a submitted one to its buyer, in the transaction that writes the reset.
    let written: Cart;
    try {
      written = await this.#write(em, cart, items, { payer, prices }, input.subject.customerAccountId, true);
    } catch (err) {
      // An order was placed from the basket meanwhile: this read has nothing left to reset.
      if (err instanceof CartNoLongerOpen) return null;
      throw err;
    }
    await this.deps.invalidate(cart.id);
    return {
      reason,
      previousOrganizationId: previous,
      approvalStatus: written.approvalStatus,
      submittedForApprovalAt: written.submittedForApprovalAt ?? null,
    };
  }

  /** Whether the next {@link resetIfUnusable} would leave this cart's payer in place; writes nothing. */
  async stillUsable(cart: Cart, subject: PayerPolicySubject): Promise<boolean> {
    const payer = cart.buyingForOrganizationId ?? null;
    return payer === null || (await this.#unusableReason(subject, payer, cart.buyingForTerms ?? null)) === null;
  }

  async #unusableReason(
    subject: PayerPolicySubject,
    payerOrganizationId: string,
    terms: 'buyer' | 'payer' | null,
  ): Promise<CartBuyingForResetReason | null> {
    const policy = this.deps.policy();
    if (!policy) return 'capability_unavailable';
    try {
      if (terms === 'payer') {
        return (await policy.pricingContext(subject, payerOrganizationId)) === null ? 'terms_changed' : null;
      }
      await policy.assertUsable(subject, payerOrganizationId);
      return null;
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 422) return 'link_not_usable';
      throw error;
    }
  }

  /**
   * Stores the payer and the new line prices, with the approval re-arm they cause for
   * `reArmFor` (`null`: the change is none an approval covers); `reset` when the system made it.
   * On another manager than the one
   * the prices were read on, the lines are read again there.
   */
  async #write(
    em: EntityManager,
    cart: Cart,
    items: readonly CartItem[],
    change: { payer: CartPayer; prices: StoredLinePrices },
    reArmFor: string | null,
    reset = false,
  ): Promise<Cart> {
    // command-coverage-ignore: the buyer's own ephemeral basket — whose terms price it and the
    // derived line prices; no order exists, and the order records the terms it was placed on
    // (FR-117). A cart in approval is written by a Command.
    const write = async (target: EntityManager, row: Cart): Promise<void | false> => {
      const { buyingForOrganizationId, buyingForTerms } = change.payer;
      const repriced = storeLinePrices(
        target === em ? items : await target.find(CartItem, { cartId: row.id }),
        change.prices,
      );
      const samePayer =
        (row.buyingForOrganizationId ?? null) === buyingForOrganizationId &&
        (row.buyingForTerms ?? null) === buyingForTerms;
      row.buyingForOrganizationId = buyingForOrganizationId;
      row.buyingForTerms = buyingForTerms;
      return repriced || !samePayer ? undefined : false;
    };
    if (this.deps.approval && reArmFor) {
      return reset
        ? this.deps.approval.writeSystemChange(em, cart, reArmFor, { cause: 'payer_reset' }, write)
        : this.deps.approval.writeContents(em, cart, reArmFor, write);
    }
    await write(em, cart);
    await em.flush();
    return cart;
  }

  /**
   * Every stored line at the price it has with `payer`, and the per-line summary (FR-113);
   * writes nothing. Promotions are re-evaluated by the cart read that follows; the summary does not
   * name them yet (see `tasks.md`, Phase 4 notes).
   */
  async #reprice(
    em: EntityManager,
    cart: Cart,
    payer: CartPayer,
    items: readonly CartItem[],
  ): Promise<{ summary: CartRepricingSummary; prices: StoredLinePrices }> {
    const prices = new Map<string, NonNullable<ReturnType<StoredLinePrices['get']>>>();
    const lines: CartRepricingSummary['lines'] = [];
    const repriced = { summary: { lines, promotionsAdded: [], promotionsRemoved: [] }, prices };
    if (items.length === 0 || !cart.salesChannelId) return repriced;
    const payerTerms = payer.buyingForTerms === 'payer' ? payer.buyingForOrganizationId : null;
    const ctx = await this.deps.linePricing.contextFor(em, {
      organizationId: cart.organizationId ?? null,
      signedIn: true,
      salesChannelId: cart.salesChannelId,
      // A-18 — on the payer's terms the engine is named the payer and no account.
      customerAccountId: payerTerms ? null : (cart.customerAccountId ?? null),
      pricingOrganizationId: payerTerms,
    });
    const products = await this.deps.catalogProducts.findByIds([...new Set(items.map((it) => it.productId))]);
    const productById = new Map(products.map((p) => [p.id, p]));
    const answers = await this.deps.linePricing.orderablePrices(
      ctx,
      items.flatMap((item) => {
        const product = productById.get(item.productId);
        return product
          ? [{ key: item.id, product, variantId: item.variantId ?? null, quantity: item.quantity, agreed: agreementOf(item) }]
          : [];
      }),
    );
    for (const item of items) {
      const before = { amount: Number(item.unitPrice), currency: item.currency };
      const answer = answers.get(item.id);
      if (!answer?.ok) {
        // FR-114 — kept, its stored price untouched; placement refuses an unpriced line.
        lines.push({ lineId: item.id, before, after: null, unpriced: true });
        continue;
      }
      prices.set(item.id, { unitPrice: answer.unitPrice, currency: answer.currency, priceSource: answer.priceSource ?? null });
      lines.push({ lineId: item.id, before, after: { amount: Number(answer.unitPrice), currency: answer.currency }, unpriced: false });
    }
    return repriced;
  }
}

/** The payer a cart is bought for, as the two columns store it. */
interface CartPayer {
  readonly buyingForOrganizationId: string | null;
  readonly buyingForTerms: 'buyer' | 'payer' | null;
}

/** The columns of a line an approval covers (`approvedContentsFingerprint`). */
function lineContents(item: CartItem): Pick<CartItem, 'productId' | 'variantId' | 'quantity' | 'unitPrice' | 'currency'> {
  return {
    productId: item.productId,
    variantId: item.variantId ?? null,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    currency: item.currency,
  };
}
