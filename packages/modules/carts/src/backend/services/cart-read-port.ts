import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CartCustomerContext,
  CartItemRecord,
  CartReadPort,
  CartRecord,
  CartSeedLine,
  CartSeedUnorderableLine,
  CartWithItems,
  CartWritePort,
} from '@endora-commerce/contracts';
import { Cart } from '../entities/cart.entity.js';
import { CartItem } from '../entities/cart-item.entity.js';
import type { CartService } from './cart-service.js';
import type { CartApprovalService } from './cart-approval-service.js';
import { isUuidShape } from '@endora-commerce/contracts';
import type { CartPlacementApplyService } from './cart-placement-apply-port.js';

/**
 * The row-level read model `carts` publishes, and the seed operation that goes
 * with it (feature 075, Phase P).
 *
 * Six inbound sites are the same pair of queries — the customer's active cart,
 * then its items — written out in `orders`' checkout, `orders`' reorder and
 * `quote_requests`' quote-to-cart conversion. Two of those three then
 * `em.create(Cart, …)` when the lookup misses and hand-build `CartItem` rows,
 * which is two modules writing this module's two tables.
 *
 * `replaceItemsForCustomer` is what they call instead. The clear-then-seed
 * rule it implements is the single-active-cart model admin order-create,
 * reorder and RFQ conversion all already assume; it was spelled out twice, in
 * two modules, and `lastActivityAt` was maintained in neither.
 */
export class CartReadService implements Pick<CartReadPort, 'findActiveForCustomer' | 'findById'> {
  constructor(private readonly emFactory: () => EntityManager) {}

  async findActiveForCustomer(ctx: CartCustomerContext): Promise<CartWithItems | null> {
    const em = this.emFactory();
    const cart = await em.findOne(Cart, {
      customerAccountId: ctx.customerAccountId,
      // The organisation is always present for a signed-in customer since
      // D-178, so the empty arm is unreachable rather than a supported mode.
      // It stays because the context type still admits a null.
      ...(ctx.organizationId === null ? {} : { organizationId: ctx.organizationId }),
      // One active basket per customer per channel (`specs/154-sales-channel-access/`).
      salesChannelId: ctx.salesChannelId,
      status: 'active',
    });
    if (!cart) return null;
    return { cart: toCartRecord(cart), items: await this.#items(em, cart.id) };
  }

  async findById(cartId: string): Promise<CartWithItems | null> {
    const em = this.emFactory();
    if (!isUuidShape(cartId)) return null;
    const cart = await em.findOne(Cart, { id: cartId });
    if (!cart) return null;
    return { cart: toCartRecord(cart), items: await this.#items(em, cart.id) };
  }

  async #items(em: EntityManager, cartId: string): Promise<CartItemRecord[]> {
    const items = await em.find(CartItem, { cartId }, { orderBy: { createdAt: 'asc', id: 'asc' } });
    return items.map(toCartItemRecord);
  }
}

export function createCartReadPort(
  emFactory: () => EntityManager,
  pricing: Pick<CartPlacementApplyService, 'findSnapshotPriceDrift'>,
): CartReadPort {
  const read = new CartReadService(emFactory);
  return {
    findActiveForCustomer: (ctx) => read.findActiveForCustomer(ctx),
    findById: (cartId) => read.findById(cartId),
    findPriceDrift: (input) => pricing.findSnapshotPriceDrift(input),
  };
}

/**
 * The write port, adapting `CartService` and adding the seed operation.
 *
 * The service arrives as a getter so the adapter resolves it from the
 * container per call rather than capturing it — it is this module's own gated
 * port, and a singleton may not hold a gate.
 */
export function createCartWritePort(
  emFactory: () => EntityManager,
  getService: () => CartService,
  /**
   * Writes a replaced basket's lines together with the approval re-arm they
   * cause (`replaceItemsForCustomer`); absent, the seed touches no approval.
   */
  getApproval?: () => Pick<CartApprovalService, 'writeContents'>,
): CartWritePort {
  const read = new CartReadService(emFactory);

  return {
    async getOrCreateForCustomer(ctx) {
      return toCartRecord(await getService().getOrCreateForCustomer(ctx));
    },

    async addItem(actor, input, options) {
      const result = await getService().addItem(actor, input, options);
      return { cart: toCartRecord(result.cart), items: result.items.map(toCartItemRecord) };
    },

    async addItems(actor, lines, options) {
      // Issue #1293 — the scope language travels on the service's actor, where
      // `POST /cart/items` carries it (`CartActor.languageTag`), so a batch from
      // another module is judged in it exactly as the route's own add is.
      const { languageTag, ...rest } = options;
      const result = await getService().addItems(
        languageTag !== undefined ? { ...actor, languageTag } : actor,
        lines,
        rest,
      );
      return {
        cart: toCartRecord(result.cart),
        items: result.items.map(toCartItemRecord),
        outcomes: result.outcomes,
      };
    },

    async previewItem(customer, line, { languageTag, ...options } = {}) {
      const { fields, price } = await getService().previewItem(
        { customer, ...(languageTag !== undefined ? { languageTag } : {}) },
        line,
        options,
      );
      const now = new Date();
      const cart: CartRecord = {
        id: randomUUID(),
        customerAccountId: customer.customerAccountId,
        organizationId: customer.organizationId,
        anonymousCartToken: null,
        salesChannelId: customer.salesChannelId,
        status: 'working',
        approvalStatus: 'not_required',
        submittedForApprovalAt: null,
        approvedAt: null,
        approvedByCustomerAccountId: null,
        rejectedAt: null,
        rejectedByActor: null,
        rejectedReason: null,
        appliedPromotionCode: null,
        convertedToQuoteRequestId: null,
        sourceQuoteRequestId: null,
        abandonmentNotifiedAt: null,
        lastActivityAt: now,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      const item: CartItemRecord = {
        recomputedUnitPrice: null,
        recomputedAt: null,
        recomputedCurrency: null,
        packagingUnitName: null,
        packagingUnitBaseQuantity: null,
        quoteSeededQuantity: null,
        updatedAt: now,
        ...fields,
        ...price,
        id: randomUUID(),
        cartId: cart.id,
        createdAt: now,
      };
      return { cart, items: [item] };
    },

    async replaceItemsForCustomer(
      ctx,
      lines,
      options,
    ): Promise<CartWithItems & { unorderable?: CartSeedUnorderableLine[] }> {
      // command-coverage-ignore: seeds the customer's own active cart from an
      // already-audited source (a reorder, an accepted quote). The cart is not
      // an auditable domain object — the order or quote that produced these
      // lines is, and its own Command has already recorded the decision.
      const em = emFactory();
      const cart = await getService().getOrCreateForCustomer(ctx);
      // Lines seeded from an accepted Quote Request carry their agreement: the
      // price holds at the quantity it was agreed for and at no other
      // (`cart-line-pricing.ts`). Any other seed — a reorder — carries none, and
      // its lines are priced like any other line, below.
      // Feature 155 (FR-028) — the agreed quantity is also what exempts the line
      // from the catalogue's minimums while the quantity still equals it
      // (`CartItemRecord.quoteSeededQuantity`). This is the only writer of
      // `agreedQuantity`: a reorder (no source) and every other path leave it
      // `null`.
      const agreed = Boolean(options?.sourceQuoteRequestId);
      const created: CartItem[] = [];
      // One line per seed line, never merged, created a millisecond apart in
      // seed order: the basket is read back by creation time, and lines sharing
      // one would fall back to their random ids — an order placed from it would
      // list them, and a quote's split product (feature 159, research N-31)
      // would meet them, in no stable order.
      const seedBase = Date.now();
      for (const [index, line] of lines.entries()) {
        // Persisted below, by the manager that writes the seed.
        const item = em.create(CartItem, {
          cartId: cart.id,
          createdAt: new Date(seedBase + index),
          productId: line.productId,
          ...(line.variantId ? { variantId: line.variantId } : {}),
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          currency: line.currency,
          ...(agreed
            ? {
                agreedQuantity: line.quantity,
                agreedUnitPrice: line.unitPrice,
                agreedCurrency: line.currency,
                // Issue #167 — the quote the agreement binds to, re-read at placement.
                quoteRequestId: options?.sourceQuoteRequestId ?? null,
                // Feature 160 (FR-030) — a quote's agreed price.
                priceSource: 'agreed' as const,
              }
            : {}),
        }, { persist: false });
        created.push(item);
      }
      // A seed without an agreement (a reorder) copies prices from the past;
      // the basket holds the prices the customer may order the lines at now,
      // so the buyer reviews and places at what they are shown.
      const unorderable: CartSeedUnorderableLine[] = [];
      let seededLines: readonly CartItem[] = created;
      if (!agreed) {
        const refused = await getService().repriceLinesForCustomer(em, ctx, created, {
          judgeVariants: true,
          judgeStock: options?.dropUnorderable === true,
        });
        // Issue #166 — a reorder asks for the lines nobody may order now to be
        // left out and named, rather than seeded at a past price placement
        // would refuse.
        if (options?.dropUnorderable) {
          seededLines = created.filter((item) => !refused.has(item.id));
          for (const item of created) {
            const reason = refused.get(item.id);
            if (!reason) continue;
            unorderable.push({ productId: item.productId, variantId: item.variantId ?? null, reason });
          }
        }
      }
      // The basket as **this** `EntityManager` holds it. `getOrCreateForCustomer`
      // answers a row managed by the service's own, so a column set on that
      // object is flushed by nobody — which is how `lastActivityAt` below went
      // unwritten here, and why the source mark is set on this one.
      const seededCart = await em.findOneOrFail(Cart, { id: cart.id });
      const write = async (target: EntityManager, row: Cart): Promise<void> => {
        const existing = await target.find(CartItem, { cartId: row.id });
        if (existing.length > 0) target.remove(existing);
        for (const item of seededLines) target.persist(item);
        // Replaced, never merged: the lines above are now the whole basket, so
        // what an earlier seed said about their origin is no longer true of it.
        row.sourceQuoteRequestId = options?.sourceQuoteRequestId ?? null;
        row.lastActivityAt = new Date();
      };
      // The basket now holds other lines than any approval covered: its approval
      // or its submission is withdrawn, as by a line edited by hand, in the transaction that writes the seed.
      const approval = getApproval?.();
      if (approval) {
        await approval.writeContents(em, seededCart, ctx.customerAccountId, write);
      } else {
        await write(em, seededCart);
        await em.flush();
      }

      const seeded = await read.findById(cart.id);
      // The cart was created or loaded one statement ago in this same
      // `EntityManager`, so a miss here is not a race — it is impossible, and
      // an empty answer would be worse than a throw because the caller is
      // about to place an order from it.
      if (!seeded) {
        throw new Error(`[carts] cart ${cart.id} vanished between seeding and reading it back.`);
      }
      return options?.dropUnorderable ? { ...seeded, unorderable } : seeded;
    },
  };
}

export function toCartRecord(cart: Cart): CartRecord {
  return {
    id: cart.id,
    customerAccountId: cart.customerAccountId ?? null,
    organizationId: cart.organizationId ?? null,
    buyingForOrganizationId: cart.buyingForOrganizationId ?? null,
    buyingForTerms: cart.buyingForTerms ?? null,
    anonymousCartToken: cart.anonymousCartToken ?? null,
    salesChannelId: cart.salesChannelId ?? null,
    status: cart.status,
    approvalStatus: cart.approvalStatus,
    submittedForApprovalAt: cart.submittedForApprovalAt ?? null,
    approvedAt: cart.approvedAt ?? null,
    approvedByCustomerAccountId: cart.approvedByCustomerAccountId ?? null,
    rejectedAt: cart.rejectedAt ?? null,
    rejectedByActor: cart.rejectedByActor ?? null,
    rejectedReason: cart.rejectedReason ?? null,
    appliedPromotionCode: cart.appliedPromotionCode ?? null,
    convertedToQuoteRequestId: cart.convertedToQuoteRequestId ?? null,
    sourceQuoteRequestId: cart.sourceQuoteRequestId ?? null,
    abandonmentNotifiedAt: cart.abandonmentNotifiedAt ?? null,
    lastActivityAt: cart.lastActivityAt,
    version: cart.version,
    createdAt: cart.createdAt,
    updatedAt: cart.updatedAt,
  };
}

export function toCartItemRecord(item: CartItem): CartItemRecord {
  return {
    id: item.id,
    cartId: item.cartId,
    productId: item.productId,
    variantId: item.variantId ?? null,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    currency: item.currency,
    recomputedUnitPrice: item.recomputedUnitPrice ?? null,
    recomputedAt: item.recomputedAt ?? null,
    recomputedCurrency: item.recomputedCurrency ?? null,
    packagingUnitId: item.packagingUnitId ?? null,
    packagingUnitName: item.packagingUnitName ?? null,
    packagingUnitBaseQuantity: item.packagingUnitBaseQuantity ?? null,
    quoteSeededQuantity: item.agreedQuantity ?? null,
    agreedUnitPrice: item.agreedUnitPrice ?? null,
    agreedCurrency: item.agreedCurrency ?? null,
    quoteRequestId: item.quoteRequestId ?? null,
    priceSource: item.priceSource ?? null,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

/** Kept beside the mapper so `CartSeedLine`'s shape is checked where it is used. */
export type { CartSeedLine };
