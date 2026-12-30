import { createHash, randomUUID } from 'node:crypto';
import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ANONYMOUS_PRODUCT_AUDIENCE,
  ERROR_CODES,
  isOrderMinimumEligibleType,
  minimumRefusal,
  type CartBatchLineInput,
  type CartBatchLineOutcome,
  type CartMergeOutcome,
  type OrganizationPermissionPort,
  type ProductAudience,
  isUuidShape,
  LINE_QUANTITY_MAX,
  type CartSeedUnorderableLine,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import {
  CartChangedMeanwhile,
  CartNoLongerOpen,
  StaleCartLinePlan,
  makeCartLineAddedCommand,
  makeCartLineQuantityCommand,
  makeCartLineRemovedCommand,
  makeCartMergedFromAnonCommand,
  type CartHistoryActor,
  type CartLineAddPlan,
  type CartLinePrice,
  type CartMergeLinePlan,
} from '../commands/cart-line.commands.js';
import { makeCartOpenedCommand, type CartOpeningLine, type CartOpeningRecord } from '../commands/cart-open.commands.js';
import { Cart } from '../entities/cart.entity.js';
import { CartItem } from '../entities/cart-item.entity.js';
import type {
  CatalogPackagingUnitRecord,
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CatalogProductRecord,
  LinePricesPort,
  ProductDisplayModePort,
  OrganizationDetailsPort,
} from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { assertMergeWritable } from '@endora-commerce/platform/tenancy';
import { droppedReasonOf, isCompositeProduct, refuseCompositeProduct } from './cart-composite-products.js';
import type { CartLineStock } from './cart-line-stock.js';
import { lineVariantCodes, refuseLineVariant } from './cart-line-variants.js';
import { basketNamesAt, basketScopeLanguage, withBasketOrderRules } from './cart-availability.js';
import type { CartRecomputeCache } from './cart-recompute-cache.js';
import { discardWorkingBasketOn } from './working-basket.js';
import {
  LINES_RESTORED_FROM_REJECTION,
  rejectedBasketToRestore,
  type RestoredFromRejection,
} from './cart-previous-rejection.js';
import { CARRIED_FROM_ORGANIZATION, type CarriedFromOrganization } from './cart-organization-change.js';
import type { CartDroppedLine } from './cart-conversion-service.js';
import {
  CartLinePricing,
  agreementOf,
  type CartLinePriceAnswer,
  type CartPricingContext,
} from './cart-line-pricing.js';
import {
  assertCartChangeMeetsMinimums,
  judgeCartBatch,
  toCartMinimumItem,
  type CartBatchRejection,
  type CartMinimumItem,
} from './cart-minimums.js';

/**
 * CartService (T125).
 *
 * Two cart shapes:
 *   - Anonymous: identified by a caller-held cookie token. No customer or
 *     organization attached.
 *   - Authenticated: the customer's single active cart.
 *
 * At login, the existing anonymous cart (if any) is merged into the
 * authenticated cart — duplicate lines have their quantities summed.
 */

export interface AnonymousContext {
  anonymousCartToken: string;
}

export interface CustomerContext {
  customerAccountId: string;
  /**
   * Feature 026 US2 — null for guest-style Customer accounts that have no
   * Organization. Carts already persist `organization_id` nullable, so the
   * service handles either case (no-org carts fall back to platform-default
   * prices via PricingService).
   */
  organizationId: string | null;
  /**
   * The channel whose basket is meant (`specs/154-sales-channel-access/`,
   * FR-030): a customer holds one active basket per channel, and every lookup
   * and every price is that channel's.
   */
  salesChannelId: string;
}

/**
 * Who a cart operation speaks for. A customer's basket is the one of
 * `customer.salesChannelId`; an anonymous one is the basket the cookie token
 * names **on `anonymousSalesChannelId`** — the request's channel, which the
 * storefront route passes. A token whose basket is on another channel names no
 * basket here (contracts/basket-attribution.md §1).
 */
export interface CartActor {
  customer?: CustomerContext;
  anonymousToken?: string;
  anonymousSalesChannelId?: string;
  /**
   * Feature 163 — the request's first `Accept-Language` tag. The basket's
   * scope language L is this tag resolved against the channel's languages
   * (`basketScopeLanguage`). A preference, never an authority: it chooses a
   * language the channel offers and nothing else.
   */
  languageTag?: string;
}

/**
 * Cart-line hard cap (feature 027 FR-001 / spec edge case "Cart contents
 * cap"). The 201st distinct line is refused with HTTP 422.
 */
export const CART_MAX_LINES = 200;

/** Refuses a batch no basket can hold, whatever its lines are; asked before anything is read for it. */
export function refuseMoreLinesThanACartHolds(count: number): void {
  if (count > CART_MAX_LINES) {
    throw new HttpError(422, ERROR_CODES.CART_LINE_CAP_EXCEEDED, 'cart_line_cap_exceeded', { maximum: CART_MAX_LINES });
  }
}

/**
 * Issue #351 (architect ruling R3 on PR #1009) — a line a request would take
 * past `LINE_QUANTITY_MAX` (an add onto an existing line, a packaging unit's
 * pieces) is refused, not clamped: `422 LINE_QUANTITY_EXCEEDED` with the
 * quantity the line would have held and the bound. Every request schema in front
 * of the cart already bounds a single quantity, so this is the case where each
 * part is in range and their product or sum is not.
 */
function refuseLineQuantityPastBound(quantity: number): void {
  if (quantity <= LINE_QUANTITY_MAX) return;
  throw new HttpError(
    422,
    ERROR_CODES.LINE_QUANTITY_EXCEEDED,
    `A line quantity may be at most ${LINE_QUANTITY_MAX.toLocaleString('en-US')}.`,
    { quantity, maximum: LINE_QUANTITY_MAX },
  );
}

/**
 * Issue #2474 — how many times a line write is planned when the line keeps
 * changing between its price and its write. Then the write is refused with
 * `409 VERSION_CONFLICT`, and nothing is written. Also how many carts an add is
 * planned into when each is closed before the line is written.
 */
const LINE_WRITE_ATTEMPTS = 3;

/**
 * The smallest quantity a cart line may hold. Carried in the refusal's
 * `details.minimum`, which is what both bundle sentences name (issue #86).
 */
export const CART_LINE_MIN_QUANTITY = 1;

/** One line a shopper asks to put in their cart (`addItem`'s input). */
export interface CartLineInput {
  productId: string;
  variantId?: string;
  /** Pieces, or units when `packagingUnitId` is set. */
  quantity: number;
  packagingUnitId?: string;
  /** Set only by a caller that names the channel itself (admin order creation). */
  salesChannelId?: string;
}

/** A line that has passed `addItem`'s preconditions (feature 155, R8). */
interface ResolvedCartLine {
  product: CatalogProductRecord;
  packagingUnit: CatalogPackagingUnitRecord | null;
  /**
   * Feature 163 (FR-079, T138) — the unit's name the line snapshots: its name in the
   * basket's scope language (an operator-named channel's default language, N2), else
   * its global name. `null` without a unit.
   */
  packagingUnitName: string | null;
  /** Base pieces. */
  effectiveQuantity: number;
}

export class CartService {
  /**
   * `pricingService` is **required** since issue #124. It used to be optional
   * "for test rigs", and the cart then read the legacy
   * `attributeValues['defaultPrice']` whenever it was missing — so a rig, a
   * wiring slip and `price_lists` switched off all produced the same thing: a
   * cart line priced from a catalogue attribute that no price list supports.
   * Absence is now a `lazyPort` gate that throws `MODULE_DISABLED` at the call,
   * which nothing downstream can mistake for a price.
   *
   * A basket belongs to the channel it is used on
   * (`specs/154-sales-channel-access/`, User Story 6): it is created on that
   * channel and every line is priced for it, so a list with a `salesChannel`
   * criterion applies on the store it targets. Every basket used to be created
   * on the system-default channel and priced there, whatever storefront it was
   * used on.
   */
  /**
   * Every line write runs as a Command (issue #2474): `cart.line_added` per
   * line, `cart.line_qty_changed`, `cart.line_removed`,
   * `cart.cart_merged_from_anon` and `cart.lines_restored_from_rejection`, each
   * staging the cart's history row on its own transaction. A buyer's change to
   * a cart in approval re-arms it there, as the child Command
   * `cart.approval_resubmission_required`. `price_lists` and `catalog` are
   * asked before a Command opens; see {@link #addLine}.
   */
  constructor(
    private readonly emFactory: () => EntityManager,
    /**
     * `price_lists`' line-resolution slice (feature 075, Phase C) — the batched
     * one since D-287 P0, so a basket's lines are priced in one call.
     */
    private readonly pricingService: LinePricesPort,
    /** `catalog`'s product read model — products, variants, packaging units. */
    private readonly catalogProducts: CatalogProductReadPort,
    /** `organizations`' read model — the buying org the price resolves against. */
    private readonly organizations: OrganizationDetailsPort,
    /**
     * `price_lists`' display mode on its own (issue #236) — what `addItem`
     * refuses a product sold on request only by when no price list holds it.
     * Required for the reason `availability` is.
     */
    private readonly displayModes: ProductDisplayModePort,
    /**
     * Feature 163 — `catalog`'s one answer to "may this shopper acquire this
     * product here, now" (FR-004): membership, effective status at (channel,
     * L), window and effective audience in one call — membership through the
     * sanctioned bridge accessor (Constitution XII) inside it. Required: an
     * optional one would make "this rig did not wire it" and "this channel
     * offers the product" the same answer, which is the fail-open shape issue
     * #259 is about.
     */
    private readonly availability: CatalogProductAvailabilityPort,
    /** Runs every line write as a Command (issue #2474). */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    private readonly recomputeCache?: CartRecomputeCache,
    /**
     * Feature 163, owner decision N2 = B — the kernel's channel accessor, read for one
     * fact: the default language of a channel an operator names, where a packaging
     * unit's name is snapshotted. Absent (some rigs) = the global name.
     */
    private readonly channelReads?: Pick<SalesChannelResolutionPort, 'getById'>,
    /**
     * `specs/170-organization-roles/` owner ruling PR-12 — `organizations`'
     * permission port, read lazily by the composition: the sign-in merge is a
     * cart write by the signed-in member and is judged against `carts.create`.
     * Absent (rigs that never merge) fails closed: no guest basket is merged.
     */
    private readonly permissions?: Pick<OrganizationPermissionPort, 'can'>,
    /** Which lines are sold out (`cart-line-stock.ts`). Absent (some rigs): none is left out for it. */
    private readonly lineStock?: Pick<CartLineStock, 'shortagesFor'>,
  ) {
    this.#linePricing = new CartLinePricing(
      this.pricingService,
      this.displayModes,
      this.organizations,
    );
  }

  /** What a line may cost at its current quantity — see `cart-line-pricing.ts`. */
  readonly #linePricing: CartLinePricing;

  /** Invalidate the per-cart price-recompute cache on every cart-side write. */
  async #invalidateRecomputeCache(cartId: string): Promise<void> {
    if (!this.recomputeCache) return;
    try {
      await this.recomputeCache.invalidate(cartId);
    } catch {
      // Cache invalidation is best-effort — never block a write.
    }
  }

  /** Who a line write's history row names: the buyer, or the system for a guest. */
  #historyActor(actor: CartActor): CartHistoryActor {
    return actor.customer
      ? { actorType: 'customer', actorId: actor.customer.customerAccountId }
      : { actorType: 'system' };
  }

  /**
   * The basket and its lines as the line writes committed them, read on a
   * manager of their own: the one the write was planned on holds the cart as it
   * was before its Commands ran.
   */
  async #readBack(cartId: string): Promise<{ cart: Cart; items: CartItem[] }> {
    const em = this.emFactory();
    const cart = await em.findOne(Cart, { id: cartId });
    if (!cart) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Cart not found.');
    return { cart, items: await em.find(CartItem, { cartId }) };
  }

  /**
   * The customer's active basket on `ctx.salesChannelId`, created on that
   * channel when there is none (FR-030). The unique index
   * `carts_one_active_per_customer_per_channel` is the "one active basket per
   * customer per channel" invariant this lookup is keyed by.
   */
  async getOrCreateForCustomer(ctx: CustomerContext): Promise<Cart> {
    const em = this.emFactory();
    return this.#getOrCreateForCustomerOn(em, ctx);
  }

  async #getOrCreateForCustomerOn(em: EntityManager, ctx: CustomerContext): Promise<Cart> {
    // A basket another request opened or closed in between is read again.
    for (let turn = 0; turn < 3; turn += 1) {
      const held = await this.#activeOf(em, ctx);
      if (held && !this.#leftBehind(held, ctx)) return held;
      const opened = await this.#openStartedBasket(em, ctx, held);
      if (opened) return opened;
      if (held) continue;
      const { cart } = await this.#findOrOpen(em, () => this.#activeOf(em, ctx), {
        customerAccountId: ctx.customerAccountId,
        organizationId: ctx.organizationId,
        salesChannelId: ctx.salesChannelId,
      });
      if (!this.#leftBehind(cart, ctx)) return cart;
    }
    throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'The basket is changing. Try again.');
  }

  #activeOf(em: EntityManager, ctx: CustomerContext): Promise<Cart | null> {
    return em.findOne(Cart, {
      customerAccountId: ctx.customerAccountId,
      salesChannelId: ctx.salesChannelId,
      status: 'active',
    });
  }

  /**
   * Issue #3375 — whether `cart` belongs to an Organization its buyer has left.
   * While an Organization merge moves that Organization's records the basket is
   * the merge's to move (`cart.merge_reassign`), so it is used as it is.
   */
  #leftBehind(cart: Cart, ctx: CustomerContext): boolean {
    if (!ofAnotherOrganization(cart, ctx)) return false;
    try {
      assertMergeWritable('organization', cart.organizationId);
    } catch (err) {
      if (err instanceof HttpError && err.code === ERROR_CODES.RECORD_MERGE_IN_PROGRESS) return false;
      // An archived Organization: nothing moves the basket any more.
    }
    return true;
  }

  /**
   * Opens a basket that does not start empty, or answers `null` when there is
   * nothing to start it with (or another request opened one meanwhile):
   *
   *  - issue #3375 — `held` is of an Organization the buyer has left: it is
   *    closed, still of that Organization, and its lines go into a new basket of
   *    the current one. A basket made from a quote carries none: the quote is
   *    the old Organization's.
   *  - issue #755 (owner ruling 2026-11-05) — the member's most recent basket on
   *    the channel was rejected and the rejection is still in force
   *    (`rejectedBasketToRestore`). Only where a basket is opened, never on one
   *    that exists (the #169 rule), so it happens once.
   *
   * Each line is taken as one the member adds now: resolved, judged and priced
   * afresh. Variant and packaging unit are kept; an agreed price, the coupon and
   * the payer are not. A line that cannot be added is skipped and named on the
   * new basket's own history row, which its notice reads. A member whose role
   * does not hold `carts.create` gets no lines.
   *
   * The lines are planned first and written with the basket in one transaction
   * (issue #3378): of several reads at once the one that opened the basket was
   * still adding the lines when another answered it empty.
   */
  async #openStartedBasket(em: EntityManager, ctx: CustomerContext, held: Cart | null): Promise<Cart | null> {
    const cartId = randomUUID();
    const source =
      held ??
      (await rejectedBasketToRestore(em, {
        id: cartId,
        customerAccountId: ctx.customerAccountId,
        organizationId: ctx.organizationId,
        salesChannelId: ctx.salesChannelId,
      }));
    if (!source) return null;
    const fromQuote = held !== null && Boolean(held.sourceQuoteRequestId);
    const lines = await em.find(CartItem, { cartId: source.id }, { orderBy: { createdAt: 'asc', id: 'asc' } });
    const startsWithLines = lines.length > 0 && !fromQuote;
    const carries = startsWithLines && (await this.#mayCreateCarts(ctx));
    if (!held && !carries) return null;

    const plan = carries ? await this.#planOpeningLines(cartId, ctx, lines) : { lines: [], added: 0, skippedLines: [] };
    let record: CartOpeningRecord;
    if (held) {
      const metadata: CarriedFromOrganization = {
        fromCartId: held.id,
        carriedLineCount: plan.added,
        skippedLines: plan.skippedLines,
        quoteLeftBehind: fromQuote && lines.length > 0,
        creationNotAllowed: startsWithLines && !carries,
      };
      record = { action: CARRIED_FROM_ORGANIZATION, metadata: { ...metadata } };
    } else {
      const metadata: RestoredFromRejection = {
        fromCartId: source.id,
        restoredLineCount: plan.added,
        skippedLines: plan.skippedLines,
      };
      record = { action: LINES_RESTORED_FROM_REJECTION, metadata: { ...metadata } };
    }
    try {
      await this.commandBus.run(
        makeCartOpenedCommand({
          cartId,
          owner: {
            customerAccountId: ctx.customerAccountId,
            organizationId: ctx.organizationId,
            salesChannelId: ctx.salesChannelId,
          },
          closes: held ? { cartId: held.id, organizationId: held.organizationId ?? null } : null,
          lines: plan.lines,
          record,
        }),
      );
    } catch (err) {
      if (err instanceof StaleCartLinePlan) return null;
      throw err;
    }
    return em.findOneOrFail(Cart, { id: cartId });
  }

  /**
   * What {@link #openStartedBasket} writes for `source`'s lines, planned as
   * {@link addItems} plans a reported batch for an empty basket: equal lines
   * summed, each priced at the quantity it then holds. Writes nothing.
   */
  async #planOpeningLines(
    cartId: string,
    ctx: CustomerContext,
    source: readonly CartItem[],
  ): Promise<{ lines: CartOpeningLine[]; added: number; skippedLines: CartDroppedLine[] }> {
    const actor: CartActor = { customer: ctx };
    const skipped = new Map<number, Omit<CartDroppedLine, 'productId'>>();
    const names = async (indexes: number[]): Promise<Map<string, string>> =>
      // Feature 174 (FR-030) — named as the basket's channel names them, in its
      // default language (`languageCode` null, N2): the basket is opened before
      // any request language is at hand. A product that is gone has no name.
      basketNamesAt(this.availability, indexes.map((index) => source[index]!.productId), ctx.salesChannelId, null);
    const refuse = (index: number, err: unknown): void => {
      if (!(err instanceof HttpError)) throw err;
      skipped.set(index, {
        productName: source[index]!.productId,
        reason: droppedReasonOf({ status: err.statusCode, code: err.code }),
      });
    };

    const resolvedLines: Array<{ index: number; input: CartBatchLineInput; resolved: ResolvedCartLine }> = [];
    for (const [index, line] of source.entries()) {
      const input = restoredLineInput(line);
      try {
        resolvedLines.push({ index, input, resolved: await this.#resolveLine(actor, input) });
      } catch (err) {
        refuse(index, err);
      }
    }
    const rejections = await this.#judgeBatch({ sourceQuoteRequestId: null }, [], resolvedLines, ctx.salesChannelId);

    const merged = new Map<string, Array<(typeof resolvedLines)[number]>>();
    for (const entry of resolvedLines) {
      const rejection = rejections.get(entry.index);
      if (rejection) {
        skipped.set(entry.index, {
          productName: entry.resolved.product.name,
          reason: 'below_minimum',
          minimum: rejection.minimum,
        });
        continue;
      }
      const key = `${entry.input.productId}|${entry.input.variantId ?? ''}|${entry.input.packagingUnitId ?? ''}`;
      merged.set(key, [...(merged.get(key) ?? []), entry]);
    }

    const lines: CartOpeningLine[] = [];
    let added = 0;
    const seedBase = Date.now();
    for (const same of merged.values()) {
      const first = same[0]!;
      try {
        const quantity = same.reduce((sum, entry) => sum + entry.resolved.effectiveQuantity, 0);
        refuseLineQuantityPastBound(quantity);
        const planned = await this.#planLine(
          { id: cartId },
          actor,
          first.input,
          { ...first.resolved, effectiveQuantity: quantity },
          // A millisecond apart: the basket is read back by creation time.
          { createdAt: new Date(seedBase + first.index) },
        );
        if (planned.kind !== 'create') throw new Error('[carts] a line of a basket being opened is always created');
        lines.push({
          plan: planned,
          metadata: {
            productId: first.input.productId,
            ...(first.input.variantId ? { variantId: first.input.variantId } : {}),
            quantity: same.reduce((sum, entry) => sum + entry.input.quantity, 0),
          },
        });
        added += same.length;
      } catch (err) {
        for (const entry of same) refuse(entry.index, err);
      }
    }

    const indexes = [...skipped.keys()].sort((x, y) => x - y);
    const named = indexes.length > 0 ? await names(indexes) : new Map<string, string>();
    const skippedLines = indexes.map((index) => {
      const { productId } = source[index]!;
      const line = skipped.get(index)!;
      return { ...line, productId, productName: named.get(productId) ?? line.productName };
    });
    return { lines, added, skippedLines };
  }

  /**
   * The basket `find` answers, or a new active one for `owner` when it answers
   * none (issue #3097). Several first reads of one page run at once, and each
   * finds no basket: the insert yields to a row another of them wrote, and that
   * row is read instead of failing on the unique index. `on conflict do nothing`
   * rather than a caught violation, because a violation would abort a
   * transaction the caller may be in.
   */
  async #findOrOpen(
    em: EntityManager,
    find: () => Promise<Cart | null>,
    owner: {
      customerAccountId?: string | null;
      organizationId?: string | null;
      anonymousCartToken?: string | null;
      salesChannelId: string;
    },
  ): Promise<{ cart: Cart }> {
    // The row that won can be closed before it is read; the next turn opens one.
    for (let turn = 0; turn < 3; turn += 1) {
      const held = await find();
      if (held) return { cart: held };
      // The Organization is written in SQL: a merge's freeze is asked first (FR-047).
      assertMergeWritable('organization', owner.organizationId);
      const now = new Date();
      const written = await em.execute<Array<{ id: string }>>(
        `insert into "carts"
           ("id", "customer_account_id", "organization_id", "anonymous_cart_token", "sales_channel_id",
            "status", "approval_status", "last_activity_at", "version", "created_at", "updated_at")
         values (?, ?, ?, ?, ?, 'active', 'not_required', ?, 1, ?, ?)
         on conflict do nothing
         returning "id"`,
        [
          randomUUID(),
          owner.customerAccountId ?? null,
          owner.organizationId ?? null,
          owner.anonymousCartToken ?? null,
          owner.salesChannelId,
          now,
          now,
          now,
        ],
      );
      if (written[0]) return { cart: await em.findOneOrFail(Cart, { id: written[0].id }) };
    }
    throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'The basket is changing. Try again.');
  }

  /**
   * A fresh working basket of the customer's on `ctx.salesChannelId` (issue
   * #169) — the cart an order is placed from when the order's lines are named
   * by the request rather than collected by the buyer. Status `working` keeps it
   * out of `carts_one_active_per_customer_per_channel` and out of every read of
   * "the customer's basket", so the active one stands beside it untouched.
   */
  async #createWorkingBasketOn(em: EntityManager, ctx: CustomerContext): Promise<Cart> {
    // command-coverage-ignore: the transient working state an order is placed
    // from; the placement that consumes it is the audited write.
    const cart = em.create(Cart, {
      customerAccountId: ctx.customerAccountId,
      organizationId: ctx.organizationId,
      status: 'working',
      salesChannelId: ctx.salesChannelId,
    });
    await em.persist(cart).flush();
    return cart;
  }

  /**
   * The active anonymous basket `token` names on `salesChannelId`, created on
   * that channel when no basket holds the token — or `null` when the token
   * already belongs to a basket that is not an active basket of this channel
   * (typically one of **another** channel). `anonymous_cart_token` is unique
   * across every basket, so such a token can start no basket here: the caller
   * treats it as "no basket" on a read, and a write mints a new token first
   * (contracts/basket-attribution.md §1). The old basket is left for the
   * abandonment sweep.
   */
  async getOrCreateForAnon(
    em: EntityManager,
    token: string,
    salesChannelId: string,
  ): Promise<Cart | null> {
    const { cart } = await this.#findOrOpen(em, () => em.findOne(Cart, { anonymousCartToken: token }), {
      anonymousCartToken: token,
      salesChannelId,
    });
    return cart.status === 'active' && cart.salesChannelId === salesChannelId ? cart : null;
  }

  /**
   * Whether `token` can address a basket on `salesChannelId` — `false` when a
   * basket that is not this channel's active one already holds it, which is
   * when a storefront write mints a new anonymous token before it adds
   * anything (contracts/basket-attribution.md §1).
   */
  async anonymousTokenUsableOn(token: string, salesChannelId: string): Promise<boolean> {
    const em = this.emFactory();
    const held = await em.findOne(
      Cart,
      { anonymousCartToken: token },
      { fields: ['id', 'status', 'salesChannelId'] },
    );
    return held === null || (held.status === 'active' && held.salesChannelId === salesChannelId);
  }

  /**
   * The basket `actor` addresses on its channel, as its caller got or created
   * it there. The route mints a new token for a token of another channel's
   * basket before it gets here; an in-process caller that did not is told so.
   *
   * Deliberately not the getter as well: `check:command-coverage` clears a
   * mutating method through the audited methods that call it **directly**
   * (one hop), so `addItem` and `addItems` call `getOrCreateForAnon` themselves.
   */
  #requireBasket(cart: Cart | null): Cart {
    if (!cart) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Cart not found.');
    return cart;
  }

  /** The channel of the basket `actor` addresses. */
  /** Feature 163 (FR-100) — one product record with the basket channel's order rules; `null` stays `null`. */
  async #withChannelRules(
    product: CatalogProductRecord | null,
    channelId: string | null | undefined,
  ): Promise<CatalogProductRecord | null> {
    if (product === null) return null;
    return (await withBasketOrderRules(this.availability, [product], channelId))[0]!;
  }

  /**
   * Feature 174 (FR-030) — one product's effective name at the basket's (channel, language), the
   * name a minimum refusal gives it; `undefined` (the Global name) for a basket with no channel.
   */
  async #basketNameOf(
    productId: string,
    channelId: string | null | undefined,
    actor: CartActor,
    language: string | undefined,
  ): Promise<string | undefined> {
    if (!channelId) return undefined;
    const names = await basketNamesAt(
      this.availability,
      [productId],
      channelId,
      basketScopeLanguage(channelId, actor.languageTag ?? language),
    );
    return names.get(productId);
  }

  #basketChannelOf(actor: CartActor): string {
    const channel = actor.customer?.salesChannelId ?? actor.anonymousSalesChannelId;
    if (!channel) {
      throw new HttpError(
        500,
        ERROR_CODES.INTERNAL,
        'Invariant violated: a cart operation names no sales channel for its basket.',
      );
    }
    return channel;
  }

  async getItems(cartId: string): Promise<CartItem[]> {
    const em = this.emFactory();
    return em.find(CartItem, { cartId });
  }

  /**
   * Adds one line to the caller's open cart. A cart an order is placed from, or
   * that is rejected, before the line is written takes no line: the add is
   * planned again — minimums and price included — into the next cart.
   */
  async addItem(
    actor: CartActor,
    input: CartLineInput,
    /** The request's language, which a minimum refusal names the product in (feature 155). */
    options: { language?: string } = {},
  ): Promise<{ cart: Cart; items: CartItem[] }> {
    for (let turn = 1; ; turn += 1) {
      try {
        return await this.#addItemToOpenCart(actor, input, options);
      } catch (err) {
        if (!(err instanceof CartNoLongerOpen) || turn >= LINE_WRITE_ATTEMPTS) throw err;
      }
    }
  }

  async #addItemToOpenCart(
    actor: CartActor,
    input: CartLineInput,
    options: { language?: string },
  ): Promise<{ cart: Cart; items: CartItem[] }> {
    const em = this.emFactory();
    assertCartActor(actor);
    const cart = this.#requireBasket(
      actor.customer
        ? await this.#getOrCreateForCustomerOn(em, actor.customer)
        : await this.getOrCreateForAnon(em, actor.anonymousToken!, this.#basketChannelOf(actor)),
    );

    const resolved = await this.#resolveLine(actor, input);
    const { product, packagingUnit, effectiveQuantity } = resolved;

    // Feature 155 (FR-006, FR-006a, FR-028) — the order minimums, judged on the
    // basket as this add would leave it. After the resolver, so a product this
    // shopper may not see answers its unknown-id 404 and never a name or a
    // minimum (FR-035); before the line cap and pricing, so a refusal writes
    // nothing and costs no `price_lists` call.
    await assertCartChangeMeetsMinimums(this.catalogProducts, {
      cart: { sourceQuoteRequestId: cart.sourceQuoteRequestId ?? null },
      items: (await em.find(CartItem, { cartId: cart.id })).map(toCartMinimumItem),
      change: {
        kind: 'add',
        productId: product.id,
        variantId: input.variantId ?? null,
        packagingUnitId: packagingUnit?.id ?? null,
        packagingUnitBaseQuantity: packagingUnit?.baseQuantity ?? null,
        quantity: effectiveQuantity,
      },
      productId: product.id,
      // Feature 163 (FR-100) — judged on the basket channel's minimum.
      product: (await withBasketOrderRules(this.availability, [product], cart.salesChannelId))[0]!,
      language: options.language,
      productName: await this.#basketNameOf(product.id, cart.salesChannelId, actor, options.language),
    });

    await this.#addLine(cart, actor, input, resolved);
    await this.#invalidateRecomputeCache(cart.id);
    return this.#readBack(cart.id);
  }

  /**
   * Feature 155 (research R8, `contracts/cart-and-checkout-api.md` §4) — add
   * several lines as one batch, the road every batch path into a cart takes.
   *
   * 1. **Resolve every line first**, through {@link #resolveLine} — exactly
   *    `addItem`'s preconditions. A line that fails keeps the refusal it met
   *    (the unknown-id `404` for a product this shopper may not see), never a
   *    name or a minimum, and takes no part in step 2 (threat F1, FR-035). With
   *    `'throw'` the first such failure is thrown here, before the cart is even
   *    created — nothing is written.
   * 2. **Judge the resolved lines with the cart, once** — two linear passes
   *    ({@link judgeCartBatch}) over one cart read and one packaging-unit read
   *    over the vetted, eligible ids (F12). Lines below a minimum are reported
   *    `below_minimum` and not added; lines already in the cart are never
   *    rejected. With `onBelowMinimum: 'throw'` any such line refuses the whole
   *    batch here instead — `422 PRODUCT_BELOW_MINIMUM_QUANTITY` /
   *    `PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY`, every offending line in
   *    `details.lines` by its `index` — before anything is written (D1).
   * 3. **Add the accepted lines** through `addItem`'s own write (line cap,
   *    quote-only and pricing refusals unchanged). With `'throw'` a refusal here
   *    is thrown as `addItem` throws it, the earlier lines staying added — so
   *    with `onBelowMinimum: 'throw'` too, where the batch is refused as a whole,
   *    these refusals are asked before the first line is written; with
   *    `'report'` it is the line's `failed` outcome. When the cart is closed
   *    before a line is written — an order was placed from it — that line and
   *    the ones after it take steps 2 and 3 again with the buyer's next cart;
   *    the lines already written stay where they are. Once a line is written, a
   *    line below a minimum there is reported, with `'throw'` too: a refusal
   *    would say that nothing was.
   *
   * `workingBasket` (a customer only, with `onLineError: 'throw'`) writes the
   * batch into a **fresh working basket** — a cart of the customer's on the
   * actor's channel in status `working` — instead of the active one: admin order
   * creation, the API intake and one-click, which place an order from exactly
   * these lines (issue #169). Step 2 judges the batch alone; the working basket
   * is created only once steps 1 and 2 have passed, and removed again when the
   * write step refuses a line, so a refused request writes nothing. The
   * customer's active basket is never read, cleared or completed by it. The
   * caller hands the returned cart's id to placement, which completes it against
   * the order or removes it when placement refuses.
   *
   * `keepRepeatedLines` (with `workingBasket` only) writes every line as a line
   * of its own — a repeated `(product, variant, unit)` is not merged into the
   * first — each priced at its own quantity, created in request order with
   * strictly increasing creation times so the basket reads back in that order.
   * The admin order creation needs it to place one product on lines of several
   * groups (feature 159, research N-31). Minimums are still judged on the
   * product's total across the batch (step 2).
   *
   * `ModuleDisabledError` is always thrown. More than {@link CART_MAX_LINES}
   * lines can never fit a cart and are refused before anything is resolved.
   */
  async addItems(
    actor: CartActor,
    lines: readonly CartBatchLineInput[],
    options: {
      onLineError: 'throw' | 'report';
      onBelowMinimum?: 'report' | 'throw';
      workingBasket?: boolean;
      keepRepeatedLines?: boolean;
      language?: string;
      /**
       * `specs/202-product-visibility-rules/` FR-091 — accept a line whose product only the
       * channel's website rule leaves out (`ProductAvailabilityScope.admitRuleExcluded`). Reaches
       * the one availability read of the batch, {@link #resolveLine}. `orders`' admin order create
       * only.
       */
      admitRuleExcluded?: true;
    },
  ): Promise<{ cart: Cart; items: CartItem[]; outcomes: CartBatchLineOutcome[] }> {
    if (options.keepRepeatedLines && !options.workingBasket) {
      throw new Error('[carts] addItems: keepRepeatedLines needs workingBasket — it describes a fresh basket.');
    }
    if (options.workingBasket && !actor.customer) {
      throw new Error('[carts] addItems: workingBasket needs a customer — only a customer places an order from one.');
    }
    if (options.workingBasket && options.onLineError !== 'throw') {
      // With 'report' a line the write step refuses is an outcome — the order
      // would be placed from part of the request.
      throw new Error("[carts] addItems: workingBasket needs onLineError 'throw' — a reported failure would leave a partly written working basket.");
    }
    refuseMoreLinesThanACartHolds(lines.length);
    assertCartActor(actor);
    const outcomes = new Map<number, CartBatchLineOutcome>();

    // Step 1 — resolution, before any write.
    const resolvedLines: Array<{ index: number; input: CartBatchLineInput; resolved: ResolvedCartLine }> = [];
    for (const [index, input] of lines.entries()) {
      try {
        resolvedLines.push({
          index,
          input,
          resolved: await this.#resolveLine(actor, input, options.admitRuleExcluded ? { admitRuleExcluded: true } : {}),
        });
      } catch (err) {
        // A presence answer is about the whole batch, never one line (issue #124).
        rethrowIfModuleDisabled(err);
        if (options.onLineError === 'throw' || !(err instanceof HttpError)) throw err;
        outcomes.set(index, failedOutcome(index, err));
      }
    }

    // A reported batch (quick order, a saved list) leaves a sold-out line out and names it; the
    // others go on. A line with fewer pieces than it asks for is added, and the basket says so.
    let orderable = resolvedLines;
    if (options.onLineError === 'report') {
      const soldOut = await this.#soldOutLines(
        { salesChannelId: this.#basketChannelOf(actor), organizationId: actor.customer?.organizationId },
        resolvedLines.map(({ index, input, resolved }) => ({
          key: String(index),
          productId: resolved.product.id,
          variantId: input.variantId ?? null,
          quantity: resolved.effectiveQuantity,
        })),
      );
      orderable = resolvedLines.filter(({ index, resolved }) => {
        if (!soldOut.has(String(index))) return true;
        const refusal = new HttpError(409, ERROR_CODES.STOCK_UNAVAILABLE, `Product ${resolved.product.id} is sold out.`);
        outcomes.set(index, failedOutcome(index, refusal));
        return false;
      });
    }

    // Kept apart, each line is created a millisecond after the one before it: the
    // basket is read back by creation time, and lines written within one
    // millisecond would otherwise fall back to their random ids.
    const kept = options.keepRepeatedLines === true;
    const seedBase = Date.now();
    let cart: Cart;
    let failure: unknown = null;
    // The lines still to be judged and written: all of them, and again the rest
    // of them each time the cart is closed before a line is written.
    let remaining = orderable;
    let written = 0;
    for (let turn = 1; ; turn += 1) {
      const em = this.emFactory();
      let rejections: Map<number, CartBatchRejection>;
      if (options.workingBasket) {
        // Step 2 — the request alone: the customer's active basket counts toward
        // nothing, and is not touched (issue #169).
        rejections = await this.#judgeBatch({ sourceQuoteRequestId: null }, [], remaining, this.#basketChannelOf(actor));
        await this.#throwIfBelowMinimum(actor, rejections, remaining, options);
        // Round B (item 3) — the write step's own refusals (no price, quote-only)
        // are judged here too, before the working basket is created, so a request
        // refused for them writes nothing.
        await this.#assertBatchOrderable(em, actor, remaining, rejections, options.keepRepeatedLines === true);
        // Only now, with nothing left to refuse the request for, is the working
        // basket created.
        cart = await this.#createWorkingBasketOn(em, actor.customer!);
      } else {
        cart = this.#requireBasket(
          actor.customer
            ? await this.#getOrCreateForCustomerOn(em, actor.customer)
            : await this.getOrCreateForAnon(em, actor.anonymousToken!, this.#basketChannelOf(actor)),
        );
        // Step 2 — the minimums with the cart, over the vetted records only.
        const stored = await em.find(CartItem, { cartId: cart.id });
        rejections = await this.#judgeBatch(cart, stored.map(toCartMinimumItem), remaining, cart.salesChannelId);
        if (written === 0) await this.#throwIfBelowMinimum(actor, rejections, remaining, options);
        if (written === 0 && options.onLineError === 'throw' && options.onBelowMinimum === 'throw') {
          const lineKey = (line: { variantId?: string | null; packagingUnitId?: string | null }, productId: string): string =>
            `${productId}|${line.variantId ?? ''}|${line.packagingUnitId ?? ''}`;
          const keys = new Set([
            ...stored.map((line) => lineKey(line, line.productId)),
            ...remaining.map(({ input, resolved }) => lineKey(input, resolved.product.id)),
          ]);
          refuseMoreLinesThanACartHolds(keys.size);
          await this.#assertBatchOrderable(em, actor, remaining, rejections, false, payerTermsOf(cart));
        }
      }

      // Step 3 — the accepted lines, in input order.
      // Feature 163 (FR-017 d) — a below-minimum outcome names the product as the
      // storefront shows it in this basket's (channel, language).
      const outcomeNames =
        rejections.size > 0 ? await this.#lineNamesAt(actor, remaining) : new Map<string, string>();
      let added = 0;
      let rest: typeof remaining = [];
      for (const [at, { index, input, resolved }] of remaining.entries()) {
        const rejection = rejections.get(index);
        if (rejection) {
          outcomes.set(
            index,
            belowMinimumOutcome(
              index,
              rejection,
              outcomeNames.get(resolved.product.id) ?? resolved.product.name,
            ),
          );
          continue;
        }
        try {
          await this.#addLine(cart, actor, input, resolved, kept ? { createdAt: new Date(seedBase + index) } : undefined);
        } catch (err) {
          if (err instanceof CartNoLongerOpen && !options.workingBasket && turn < LINE_WRITE_ATTEMPTS) {
            rest = remaining.slice(at);
            break;
          }
          // A working basket is removed whatever refused its line, a presence
          // answer included — which still travels, below.
          if (options.workingBasket) {
            failure = err;
            break;
          }
          rethrowIfModuleDisabled(err);
          if (options.onLineError === 'throw' || !(err instanceof HttpError)) {
            failure = err;
            break;
          }
          outcomes.set(index, failedOutcome(index, err));
          continue;
        }
        added += 1;
        outcomes.set(index, { index, status: 'added' });
      }
      // The lines already written stay written, so the basket's bookkeeping
      // follows them even when a later line is about to be thrown.
      if (added > 0) await this.#invalidateRecomputeCache(cart.id);
      written += added;
      if (rest.length === 0) break;
      remaining = rest;
    }

    // A working basket the write step refused a line of is the request's own
    // and nobody else's: it goes, lines and history rows with it, so a refused
    // request leaves nothing behind (issue #169). On a manager of its own: the
    // lines' Commands moved the basket past the version `em` holds.
    if (failure !== null && options.workingBasket) {
      await discardWorkingBasketOn(this.emFactory(), { cartId: cart.id });
      throw failure;
    }
    if (failure !== null) throw failure;

    return {
      ...(await this.#readBack(cart.id)),
      outcomes: Array.from(outcomes.values()).sort((a, b) => a.index - b.index),
    };
  }

  /**
   * Issue #3892 — the line a working basket of just this one would hold, priced: resolved, judged
   * and planned as {@link addItems} does it, and not written.
   */
  async previewItem(
    actor: CartActor & { customer: CustomerContext },
    input: CartBatchLineInput,
    options: { language?: string } = {},
  ): Promise<Extract<CartLineAddPlan, { kind: 'create' }>> {
    const line = { index: 0, input, resolved: await this.#resolveLine(actor, input) };
    const rejections = await this.#judgeBatch({ sourceQuoteRequestId: null }, [], [line], this.#basketChannelOf(actor));
    await this.#throwIfBelowMinimum(actor, rejections, [line], { ...options, onBelowMinimum: 'throw' });
    // A basket nobody has: the plan reads no line of it, so it is always a new line.
    const plan = await this.#planLine({ id: randomUUID() }, actor, input, line.resolved, { createdAt: new Date() });
    if (plan.kind !== 'create') throw new Error('[carts] previewItem: a basket without lines has none to add to.');
    return plan;
  }

  async #soldOutLines(
    basket: Parameters<CartLineStock['shortagesFor']>[0],
    lines: Parameters<CartLineStock['shortagesFor']>[1],
  ): Promise<Set<string>> {
    const shortages = (await this.lineStock?.shortagesFor(basket, lines)) ?? new Map<string, never>();
    return new Set([...shortages].filter(([, shortage]) => shortage.soldOut).map(([key]) => key));
  }

  /**
   * The write step's pricing refusals, asked before a `workingBasket` batch
   * creates its basket, and before a batch refused as a whole writes its first
   * line (`'throw'` mode): every line to be written is priced at
   * the quantity its write will price it at — the running total of its
   * `(product, variant, unit)` key, as `#planLine` merges a repeated line into
   * the first. The basket being written is a fresh one, so there is no agreed
   * line to price at and no line cap to meet (a batch holds at most
   * `CART_MAX_LINES` lines). Refuses with exactly the refusal the write would
   * raise. A price edited between this and the write can still refuse a line
   * once the working basket exists — which then removes it; placement prices the basket again either way. With
   * `keepRepeated` no line merges, so each is priced at its own quantity.
   */
  async #assertBatchOrderable(
    em: EntityManager,
    actor: CartActor,
    resolvedLines: ReadonlyArray<{ index: number; input: CartBatchLineInput; resolved: ResolvedCartLine }>,
    rejections: ReadonlyMap<number, CartBatchRejection>,
    keepRepeated: boolean,
    /** `payerTermsOf` the basket written to; a working basket has none. */
    pricingOrganizationId: ReturnType<typeof payerTermsOf> = null,
  ): Promise<void> {
    const pricingCtx = await this.#linePricing.contextFor(em, {
      organizationId: actor.customer?.organizationId ?? null,
      signedIn: actor.customer !== undefined,
      salesChannelId: this.#basketChannelOf(actor),
      customerAccountId: actor.customer?.customerAccountId ?? null,
      pricingOrganizationId,
    });
    const quantities = new Map<string, number>();
    const lines: Array<Parameters<CartLinePricing['orderablePrices']>[1][number]> = [];
    for (const { index, input, resolved } of resolvedLines) {
      if (rejections.has(index)) continue;
      const key = `${resolved.product.id}|${input.variantId ?? ''}|${input.packagingUnitId ?? ''}`;
      const quantity = (keepRepeated ? 0 : (quantities.get(key) ?? 0)) + resolved.effectiveQuantity;
      quantities.set(key, quantity);
      lines.push({
        key: String(lines.length),
        product: resolved.product,
        variantId: input.variantId ?? null,
        quantity,
      });
    }
    // D-287 P0 — the batch is priced in one call; the first line that cannot
    // be ordered refuses, in line order, exactly as the per-line loop did.
    const answers = await this.#linePricing.orderablePrices(pricingCtx, lines);
    for (const line of lines) this.#refuseUnorderable(answers.get(line.key)!, line);
  }

  /**
   * R8 step 2 — one cart read and one packaging-unit read, over the products the
   * resolver has already vetted and only the eligible ones among them (F12).
   */
  async #judgeBatch(
    cart: Pick<Cart, 'sourceQuoteRequestId'>,
    basket: readonly CartMinimumItem[],
    resolvedLines: ReadonlyArray<{ index: number; input: CartBatchLineInput; resolved: ResolvedCartLine }>,
    /** Feature 163 (FR-100) — the basket's channel, whose minimums the batch is judged on. */
    channelId: string | null | undefined,
  ): Promise<Map<number, CartBatchRejection>> {
    if (resolvedLines.length === 0) return new Map();
    const vetted = new Map(resolvedLines.map(({ resolved }) => [resolved.product.id, resolved.product]));
    const products = new Map(
      (await withBasketOrderRules(this.availability, [...vetted.values()], channelId)).map((p) => [p.id, p]),
    );
    const eligibleIds = [...products.values()]
      .filter((product) => isOrderMinimumEligibleType(product.type))
      .map((product) => product.id);
    const packagingUnits =
      eligibleIds.length > 0 ? await this.catalogProducts.listPackagingUnitsByProductIds(eligibleIds) : [];
    return judgeCartBatch(
      { sourceQuoteRequestId: cart.sourceQuoteRequestId ?? null },
      basket,
      resolvedLines.map(({ index, resolved }) => ({
        index,
        productId: resolved.product.id,
        quantity: resolved.effectiveQuantity,
        packagingUnitId: resolved.packagingUnit?.id ?? null,
        packagingUnitBaseQuantity: resolved.packagingUnit?.baseQuantity ?? null,
      })),
      { products: [...products.values()], packagingUnits },
    );
  }

  /**
   * `onBelowMinimum: 'throw'` (D1) — the whole batch refused for its rejected
   * lines, before anything is written: the first line's minimum code, every
   * rejected line in `details.lines` by its batch `index`, each product named in
   * `options.language`. The figures (`total`, `units`) are the judgement's own.
   */
  async #throwIfBelowMinimum(
    actor: CartActor,
    rejections: ReadonlyMap<number, CartBatchRejection>,
    resolvedLines: ReadonlyArray<{ index: number; resolved: ResolvedCartLine; input: CartBatchLineInput }>,
    options: { onBelowMinimum?: 'report' | 'throw'; language?: string },
  ): Promise<void> {
    if (options.onBelowMinimum !== 'throw' || rejections.size === 0) return;
    const violations = [...rejections.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, rejection]) => ({ ...rejection, key: String(index) }));
    // Feature 163 (FR-017 d) — the names the storefront shows in this basket.
    const effective = await this.#lineNamesAt(actor, resolvedLines);
    const names = new Map(
      resolvedLines.map(({ resolved }) => [
        resolved.product.id,
        effective.get(resolved.product.id) ?? resolved.product.name,
      ]),
    );
    const refusal = minimumRefusal(violations, names, 'index');
    if (refusal === null) return;
    throw new HttpError(422, ERROR_CODES[refusal.code], refusal.message, refusal.details);
  }

  /**
   * Feature 163 (FR-017 d) — the effective names of a batch's products at the
   * basket's (channel, language): `catalog`'s answer, the walk a storefront card
   * shows. An operator naming the channel is answered in its default language (N2).
   */
  async #lineNamesAt(
    actor: CartActor,
    resolvedLines: ReadonlyArray<{ resolved: ResolvedCartLine; input: CartBatchLineInput }>,
  ): Promise<Map<string, string>> {
    const named = resolvedLines.find(({ input }) => input.salesChannelId)?.input.salesChannelId;
    if (resolvedLines.length === 0) return new Map();
    const channelId = named ?? this.#basketChannelOf(actor);
    const texts = await this.availability.effectiveTexts(
      [...new Set(resolvedLines.map(({ resolved }) => resolved.product.id))],
      { channelId, languageCode: named ? null : basketScopeLanguage(channelId, actor.languageTag) },
    );
    return new Map([...texts].map(([id, text]) => [id, text.name]));
  }

  /**
   * The write of one resolved line, the minimum already decided, as the
   * `cart.line_added` Command (issue #2474): planned — and priced through
   * `price_lists` — by {@link #planLine} before the Command opens, then written
   * by the Command, which locks the cart, re-reads the line and stages the
   * history row and the approval re-arm on its transaction. A line another
   * request changed in between is planned again from what is there now, at most
   * {@link LINE_WRITE_ATTEMPTS} times; then `409 VERSION_CONFLICT`.
   */
  async #addLine(
    cart: Cart,
    actor: CartActor,
    input: CartLineInput,
    resolved: ResolvedCartLine,
    separate?: { createdAt: Date },
  ): Promise<void> {
    for (let attempt = 0; attempt < LINE_WRITE_ATTEMPTS; attempt += 1) {
      const plan = await this.#planLine(cart, actor, input, resolved, separate);
      try {
        await this.commandBus.run(
          makeCartLineAddedCommand({
            cartId: cart.id,
            plan,
            ...(actor.customer ? { customerAccountId: actor.customer.customerAccountId } : {}),
            history: {
              ...this.#historyActor(actor),
              metadata: {
                productId: input.productId,
                ...(input.variantId ? { variantId: input.variantId } : {}),
                quantity: input.quantity,
              },
            },
          }),
        );
        return;
      } catch (err) {
        if (!(err instanceof StaleCartLinePlan)) throw err;
      }
    }
    throw new CartChangedMeanwhile();
  }

  /**
   * What adding one resolved line does to the basket as it is now, read on a
   * manager of its own so a plan made again sees what another request wrote:
   * bump the line matching `(product, variant, unit)` or create one behind the
   * line cap and the quote-only refusal, priced through `price_lists`.
   * `separate` (a `keepRepeatedLines` batch) always creates a line, at the
   * creation time given. Writes nothing.
   */
  async #planLine(
    cart: Pick<Cart, 'id' | 'buyingForOrganizationId' | 'buyingForTerms'>,
    actor: CartActor,
    input: CartLineInput,
    resolved: ResolvedCartLine,
    separate?: { createdAt: Date },
  ): Promise<CartLineAddPlan> {
    const em = this.emFactory();
    const { product, packagingUnit, packagingUnitName, effectiveQuantity } = resolved;
    // If the same product+variant+packaging-unit is already in the cart, bump
    // quantity. A packaging-unit line and a single-piece line of the same
    // product stay distinct (different `packagingUnitId`).
    const existing = separate
      ? null
      : await em.findOne(CartItem, {
          cartId: cart.id,
          productId: product.id,
          variantId: input.variantId ?? null,
          packagingUnitId: input.packagingUnitId ?? null,
        });
    const pricingCtx = await this.#linePricing.contextFor(em, {
      organizationId: actor.customer?.organizationId ?? null,
      signedIn: actor.customer !== undefined,
      salesChannelId: this.#basketChannelOf(actor),
      customerAccountId: actor.customer?.customerAccountId ?? null,
      pricingOrganizationId: payerTermsOf(cart),
    });
    if (existing) {
      // The quantity the plan is made from, taken before `price_lists` is asked.
      const fromQuantity = existing.quantity;
      // The merged line is a line of a new quantity, so it takes the price for
      // that quantity — a quantity-tier bracket the old quantity reached does
      // not carry over, and an agreed price holds only at the agreed quantity.
      const quantity = fromQuantity + effectiveQuantity;
      refuseLineQuantityPastBound(quantity);
      const price = await this.#orderablePriceOrRefuse(pricingCtx, {
        product,
        variantId: existing.variantId ?? null,
        quantity,
        agreed: agreementOf(existing),
      });
      return { kind: 'bump', itemId: existing.id, fromQuantity, quantity, price: linePrice(price) };
    }
    // Feature 027 FR-001: enforce the 200-line cap on the 201st distinct
    // (productId, variantId) pair. Foundation duplicate-summation above
    // does not trigger the cap.
    const currentLineCount = await em.count(CartItem, { cartId: cart.id });
    if (currentLineCount >= CART_MAX_LINES) {
      throw new HttpError(
        422,
        ERROR_CODES.CART_LINE_CAP_EXCEEDED,
        'cart_line_cap_exceeded',
      );
    }
    // T084 / issue #236 — a product sold on request only is refused, and since
    // the price is what the order is placed at, so is a product nobody priced
    // (it used to become a line at `0.00`).
    const price = await this.#orderablePriceOrRefuse(pricingCtx, {
      product,
      variantId: input.variantId ?? null,
      quantity: effectiveQuantity,
    });
    return {
      kind: 'create',
      separate: separate !== undefined,
      lineCap: CART_MAX_LINES,
      fields: {
        productId: product.id,
        variantId: input.variantId ?? null,
        packagingUnitId: packagingUnit?.id ?? null,
        ...(packagingUnit
          ? {
              packagingUnitName: packagingUnitName ?? packagingUnit.name,
              packagingUnitBaseQuantity: packagingUnit.baseQuantity,
            }
          : {}),
        quantity: effectiveQuantity,
        ...(separate ? { createdAt: separate.createdAt } : {}),
      },
      // Feature 160 (FR-030) — the tier that priced the line, written with it.
      price: linePrice(price),
    };
  }

  /**
   * `addItem`'s preconditions, in its order (feature 155, research R8, threat F1):
   * the quantity floor, the product's existence and visibility to this shopper,
   * the channel's assortment, and the packaging unit belonging to the product.
   * One private resolver so every add path — the single add and the batch — asks
   * exactly the same questions and gives exactly the same unknown-id answers.
   * Writes nothing.
   */
  async #resolveLine(
    actor: CartActor,
    input: CartLineInput,
    /** Spec 202 FR-091 — `addItems`' `admitRuleExcluded`; never set by the single add. */
    judge: { admitRuleExcluded?: true } = {},
  ): Promise<ResolvedCartLine> {
    // Issue #86 — a refusal of its own, not `VALIDATION_FAILED`: the envelope
    // never replaces that code's message, so the sentence below was answered in
    // English whatever the reader asked for. `details.minimum` is what both
    // bundle sentences name. Every request schema in front of this method
    // already requires a positive integer, so this is what an in-process caller
    // of the cart write port meets.
    if (input.quantity < CART_LINE_MIN_QUANTITY) {
      throw new HttpError(
        422,
        ERROR_CODES.CART_QUANTITY_INVALID,
        `Quantity must be at least ${CART_LINE_MIN_QUANTITY}.`,
        { quantity: input.quantity, minimum: CART_LINE_MIN_QUANTITY },
      );
    }
    const product = await this.catalogProducts.findById(input.productId);
    // Issue #227 / #259 / feature 163 — a product this shopper may not acquire
    // here, now, is a product they may not put in a cart. The read port is the
    // row-level one and applies no policy of its own, deliberately: an order
    // line has to resolve its product long after the operator restricted it.
    // That makes enforcement the caller's, and this caller is holding a
    // `productId` the buyer chose.
    //
    // 404 and not 403, matching the product detail: "does not exist", "sold on
    // another channel", "restricted to another organisation", "switched off in
    // this language" and "outside its publication window" have to be one
    // answer, or the set of them is an enumeration oracle over an operator's
    // private assortment — the defect issue #174 found in the type-ahead.
    const notFound = (): HttpError =>
      new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    if (!product) throw notFound();
    // The channel is the basket's: the one the route resolved and handed over
    // on the actor (`#basketChannelOf`, which refuses an actor naming none), so
    // there is no audience-only answer for a basket — every add is asked at a
    // channel (security review, checkpoint B). The one exception is a caller
    // that names the channel itself: an administrator creating an order on a
    // customer's behalf chooses the order's channel in the request body (buyer
    // routes never pass `salesChannelId`), and is answered in that channel's
    // default language (N2).
    const channelId = input.salesChannelId ?? this.#basketChannelOf(actor);
    const scopeLanguage = input.salesChannelId ? null : basketScopeLanguage(channelId, actor.languageTag);
    const available = await this.availability.filterAvailable([product.id], {
      channelId,
      languageCode: scopeLanguage,
      audience: cartAudience(actor),
      ...(judge.admitRuleExcluded ? { admitRuleExcluded: true as const } : {}),
    });
    if (!available.has(product.id)) throw notFound();
    // Issue #3376 — asked after the visibility: a set this shopper may not see is not found.
    refuseCompositeProduct(product);
    await refuseLineVariant(this.catalogProducts, product, input.variantId);

    // Feature 043 — ordering by a packaging unit (e.g. a pallet): the line is
    // measured in base pieces (`baseQuantity × units`) and snapshots the unit
    // name so the cart/order/RFQ can append it to the product name.
    //
    // `findPackagingUnitInProduct` is the two-argument form of the same read:
    // the "does this unit belong to this product?" test was the second half of
    // the `where` clause and stays inside one query.
    let packagingUnit: CatalogPackagingUnitRecord | null = null;
    if (input.packagingUnitId) {
      packagingUnit = await this.catalogProducts.findPackagingUnitInProduct(
        product.id,
        input.packagingUnitId,
      );
      if (!packagingUnit) {
        throw new HttpError(
          404,
          ERROR_CODES.PACKAGING_UNIT_NOT_FOUND,
          'Packaging unit not found for this product.',
        );
      }
    }
    const effectiveQuantity = packagingUnit
      ? packagingUnit.baseQuantity * input.quantity
      : input.quantity;
    // Issue #351 — the pieces, not the units, are what the line stores.
    refuseLineQuantityPastBound(effectiveQuantity);
    // Feature 163 (FR-079, T138; owner decision 2026-10-26) — the snapshot takes the
    // unit's name in the basket's language; a placed line keeps it, never re-resolved.
    // An operator naming the channel has no request language: the name is taken at
    // that channel's default language (owner decision N2 = B), as the product name
    // beside it is. The channel is read only when a unit is named.
    const unitLanguage =
      packagingUnit && input.salesChannelId
        ? await this.#channelDefaultLanguage(input.salesChannelId)
        : scopeLanguage;
    // Feature 174 (`contracts/readers.md` §1) — the unit's effective name at the line's (C, L):
    // C×L → C → Global. An empty override (nothing shown) keeps the Global name on the snapshot,
    // so a placed line always names its unit.
    const unitNames = packagingUnit
      ? await this.availability.effectivePackagingUnitNames([packagingUnit.id], { channelId, languageCode: unitLanguage })
      : new Map<string, string | null>();
    const packagingUnitName = packagingUnit ? (unitNames.get(packagingUnit.id) ?? packagingUnit.name) : null;
    return { product, packagingUnit, packagingUnitName, effectiveQuantity };
  }

  /** N2 — a named channel's default language, `null` (the global name) when unknown. */
  async #channelDefaultLanguage(channelId: string): Promise<string | null> {
    if (!this.channelReads) return null;
    return (await this.channelReads.getById(channelId))?.defaultLanguage ?? null;
  }

  /**
   * The price a line may be stored at, or the refusal the buyer reads.
   *
   * There is no `catch` around the resolution (issue #84): `null` is the
   * price-list engine's own "nothing applies", which the chain in
   * `cart-line-pricing.ts` answers with the Product's own price, and an absent
   * `price_lists` throws `MODULE_DISABLED` through this method to the route
   * (issue #124).
   */
  async #orderablePriceOrRefuse(
    ctx: CartPricingContext,
    line: Parameters<CartLinePricing['orderablePrice']>[1],
  ): Promise<Extract<CartLinePriceAnswer, { ok: true }>> {
    return this.#refuseUnorderable(await this.#linePricing.orderablePrice(ctx, line), line);
  }

  /** The refusal half of {@link #orderablePriceOrRefuse}, for an answer already in hand. */
  #refuseUnorderable(
    answer: CartLinePriceAnswer,
    line: { product: { id: string } },
  ): Extract<CartLinePriceAnswer, { ok: true }> {
    if (answer.ok) return answer;
    if (answer.reason === 'quote_only') {
      // Issue #86 — its own code: raised as `VALIDATION_FAILED` it could not
      // be told from a malformed request, and the buyer read the identifier
      // `product_quote_only` in every language.
      throw new HttpError(
        400,
        ERROR_CODES.CART_PRODUCT_QUOTE_ONLY,
        'This product is sold on request only and cannot be added to the cart.',
        { productId: line.product.id },
      );
    }
    throw new HttpError(
      422,
      ERROR_CODES.CART_PRODUCT_UNPRICED,
      'This product has no price and cannot be added to the cart.',
      { productId: line.product.id },
    );
  }

  /**
   * The caller's cart line `itemId` — the one lookup every route addressing a
   * line by its id goes through (`updateItem`, `removeItem`, saving a line to a
   * shopping list), so they all accept the same lines: a line of the caller's
   * basket on the request's basket channel. Any other id, a malformed one
   * included, answers `404 NOT_FOUND` "Cart item not found.".
   */
  async getCallerLine(actor: CartActor, itemId: string): Promise<CartItem> {
    return (await this.#callerLine(this.emFactory(), actor, itemId)).item;
  }

  async #callerLine(
    em: EntityManager,
    actor: CartActor,
    itemId: string,
  ): Promise<{ item: CartItem; cart: Cart }> {
    if (!isUuidShape(itemId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Cart item not found.');
    const item = await em.findOne(CartItem, { id: itemId });
    if (!item) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Cart item not found.');
    const cart = this.#callerCartOfLine(await em.findOne(Cart, { id: item.cartId }), actor);
    return { item, cart };
  }

  /**
   * A line set to `quantity`, or removed at 0, as the `cart.line_qty_changed` /
   * `cart.line_removed` Command (issue #2474). The minimums and the price for
   * the new quantity are asked before the Command opens; the Command re-reads
   * the line under a lock, and a line another request changed in between is
   * planned again, at most {@link LINE_WRITE_ATTEMPTS} times.
   */
  async updateItem(
    actor: CartActor,
    itemId: string,
    quantity: number,
    /** The request's language, which a minimum refusal names the product in (feature 155). */
    options: { language?: string } = {},
  ): Promise<{ cart: Cart; items: CartItem[] }> {
    for (let attempt = 0; attempt < LINE_WRITE_ATTEMPTS; attempt += 1) {
      const plan = await this.#planQuantity(actor, itemId, quantity, options);
      try {
        await this.commandBus.run(
          makeCartLineQuantityCommand({
            cartId: plan.cart.id,
            itemId,
            fromQuantity: plan.fromQuantity,
            quantity,
            price: plan.price,
            ...(actor.customer ? { customerAccountId: actor.customer.customerAccountId } : {}),
            history: this.#historyActor(actor),
          }),
        );
      } catch (err) {
        if (err instanceof StaleCartLinePlan) continue;
        throw err;
      }
      await this.#invalidateRecomputeCache(plan.cart.id);
      return this.#readBack(plan.cart.id);
    }
    throw new CartChangedMeanwhile();
  }

  /**
   * `updateItem`'s plan, on a manager of its own: the caller's line as it is
   * now, the minimums judged on the new quantity, and the price for it.
   * Writes nothing.
   */
  async #planQuantity(
    actor: CartActor,
    itemId: string,
    quantity: number,
    options: { language?: string },
  ): Promise<{ cart: Cart; fromQuantity: number; price: CartLinePrice | null }> {
    const em = this.emFactory();
    const { item, cart } = await this.#callerLine(em, actor, itemId);
    // The quantity the plan is made from, taken before `catalog` and
    // `price_lists` are asked.
    const fromQuantity = item.quantity;

    // Feature 155 — an edit to 0 removes the line and is never refused (FR-007).
    // Any other quantity is judged like an add, on the line's new quantity; a
    // line whose product record is gone answers 404 (FR-037). Refused → the line
    // is left as it was.
    if (quantity > 0) {
      await assertCartChangeMeetsMinimums(this.catalogProducts, {
        cart: { sourceQuoteRequestId: cart.sourceQuoteRequestId ?? null },
        items: (await em.find(CartItem, { cartId: cart.id })).map(toCartMinimumItem),
        change: { kind: 'edit', itemId: item.id, quantity },
        productId: item.productId,
        // Feature 163 (FR-100) — judged on the basket channel's minimum.
        product: await this.#withChannelRules(await this.catalogProducts.findById(item.productId), cart.salesChannelId),
        language: options.language,
        productName: await this.#basketNameOf(item.productId, cart.salesChannelId, actor, options.language),
      });
    }

    if (quantity <= 0 || quantity === fromQuantity) {
      return { cart, fromQuantity, price: null };
    }
    // A new quantity takes the price for that quantity: a quantity-tier
    // bracket the old quantity reached does not carry over, and an agreed
    // price holds only at the agreed quantity.
    const product = await this.catalogProducts.findById(item.productId);
    if (!product) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }
    const pricingCtx = await this.#linePricing.contextFor(em, {
      organizationId: actor.customer?.organizationId ?? cart.organizationId ?? null,
      signedIn: actor.customer !== undefined,
      salesChannelId: this.#basketChannelOf(actor),
      customerAccountId: actor.customer?.customerAccountId ?? cart.customerAccountId ?? null,
      pricingOrganizationId: payerTermsOf(cart),
    });
    const price = await this.#orderablePriceOrRefuse(pricingCtx, {
      product,
      variantId: item.variantId ?? null,
      quantity,
      agreed: agreementOf(item),
    });
    return { cart, fromQuantity, price: linePrice(price) };
  }

  /** A line taken out of the caller's basket, as the `cart.line_removed` Command (issue #2474). */
  async removeItem(
    actor: CartActor,
    itemId: string,
  ): Promise<{ cart: Cart; items: CartItem[] }> {
    const { cart } = await this.#callerLine(this.emFactory(), actor, itemId);
    await this.commandBus.run(
      makeCartLineRemovedCommand({
        cartId: cart.id,
        itemId,
        ...(actor.customer ? { customerAccountId: actor.customer.customerAccountId } : {}),
        history: this.#historyActor(actor),
      }),
    );
    await this.#invalidateRecomputeCache(cart.id);
    return this.#readBack(cart.id);
  }

  /**
   * Explicit "this buyer just opened the cart page" ping (feature 027 §R4 /
   * FR-032). Bumps `last_activity_at` and, if the cart had transitioned to
   * `abandoned`, brings it back to `active` and clears
   * `abandonment_notified_at` so the next abandonment cycle can notify
   * again. No-op on a missing cart.
   */
  async touch(actor: CartActor): Promise<Cart | null> {
    // command-coverage-ignore: bumps the ephemeral cart's lastActivityAt for the
    // abandonment sweep — transient bookkeeping, not an audited domain mutation.
    const em = this.emFactory();
    let held: Cart | null = null;
    if (actor.customer) {
      held = await this.#touchedBasketOf(em, actor.customer);
    } else if (actor.anonymousToken) {
      held = await em.findOne(Cart, {
        anonymousCartToken: actor.anonymousToken,
        salesChannelId: this.#basketChannelOf(actor),
        status: { $in: ['active', 'abandoned'] },
      });
    }
    if (!held) return null;
    const { id } = held;
    return this.emFactory().transactional(async (tx) => {
      // A cart another request holds is in use, by an order placed from it above
      // all: opening the cart page does not wait for it.
      const cart = await tx.findOne(
        Cart,
        { id, status: { $in: ['active', 'abandoned'] } },
        { lockMode: LockMode.PESSIMISTIC_PARTIAL_WRITE },
      );
      if (!cart) return null;
      cart.lastActivityAt = new Date();
      if (cart.status === 'abandoned') {
        cart.status = 'active';
        cart.abandonmentNotifiedAt = null;
      }
      await tx.flush();
      return cart;
    });
  }

  /**
   * The basket a customer's page-open bumps: the active one, or — with none —
   * the most recent the sweep marked abandoned, which comes back. Only a basket
   * of the current Organization (issue #3375): one closed because its buyer
   * left the Organization was never swept (`abandonmentNotifiedAt` is null) and
   * stays closed, for good.
   */
  async #touchedBasketOf(em: EntityManager, ctx: CustomerContext): Promise<Cart | null> {
    const active = await this.#activeOf(em, ctx);
    if (active) return ofAnotherOrganization(active, ctx) ? null : active;
    const swept = await em.findOne(
      Cart,
      {
        customerAccountId: ctx.customerAccountId,
        salesChannelId: ctx.salesChannelId,
        status: 'abandoned',
        abandonmentNotifiedAt: { $ne: null },
      },
      { orderBy: { lastActivityAt: 'desc' } },
    );
    return swept && !ofAnotherOrganization(swept, ctx) ? swept : null;
  }

  /**
   * Merge an anonymous cart's items into the customer's cart at login
   * time (feature 037-cart-merge-on-login).
   *
   * Returns a `CartMergeOutcome` diagnostic the caller (the login route
   * via the `onLogin` hook) uses to surface the result to the storefront
   * and to decide whether to clear the stale `b2b_cart_anon` cookie.
   * See specs/037-cart-merge-on-login/contracts/cart-merge.md § 3.
   *
   * State matrix:
   *   - `adopted`        — the customer had no active cart; the anon
   *     cart's lines were placed onto a freshly-created destination.
   *   - `merged`         — the customer already had an active cart and
   *     ≥ 1 anon line was moved or summed into it.
   *   - `noop_empty`     — the anon cart was found but carried no items;
   *     the source row is still flipped to `completed` + detokenised
   *     (cleanup), no audit row is written.
   *   - `noop_no_anon`   — no cart for the supplied token; no DB change.
   *   - `skipped_permission` — the member's role lacks `carts.create`
   *     (`specs/170-organization-roles/` owner ruling PR-12, FR-030a): the
   *     guest basket is left exactly as it was — `active`, its token and its
   *     lines — and nothing is audited. Judged after the source basket is
   *     located and before any merge write, so a member who could not have
   *     built the basket signed in does not carry it in by signing in. The
   *     destination is the member's basket as `noop_no_anon` answers it, the
   *     one `GET /api/v1/cart` would read.
   *
   * Coupons on the source cart are NOT carried to the destination
   * (R-05 / FR-010 — the destination's existing `appliedPromotionCode`
   * is preserved verbatim).
   *
   * Both baskets are those of `ctx.salesChannelId`, the sign-in request's
   * channel (`specs/154-sales-channel-access/`, contracts/basket-attribution.md
   * §3): an anonymous basket of another channel is left alone and the outcome
   * is `noop_no_anon`.
   */
  async mergeAnonymousIntoCustomer(
    anonymousToken: string,
    ctx: CustomerContext,
  ): Promise<CartMergeOutcome> {
    // Issue #2474 — the merge is planned, its lines repriced through
    // `price_lists`, before its Command opens; the Command locks both baskets
    // and writes only when their lines are still the planned ones. Otherwise it
    // is planned again from what is there now.
    for (let attempt = 0; attempt < LINE_WRITE_ATTEMPTS; attempt += 1) {
      const planned = await this.#planMerge(anonymousToken, ctx);
      if (planned.command === null) return planned.outcome;
      try {
        await this.commandBus.run(planned.command);
      } catch (err) {
        if (err instanceof StaleCartLinePlan) continue;
        throw err;
      }
      return planned.outcome;
    }
    throw new CartChangedMeanwhile();
  }

  /**
   * `mergeAnonymousIntoCustomer`'s plan, on a manager of its own: the outcome,
   * and the Command that writes it — `null` for the two outcomes that write
   * nothing (`noop_no_anon`, `skipped_permission`). The guest lines are
   * repriced here, on copies: nothing this manager holds is written.
   */
  async #planMerge(
    anonymousToken: string,
    ctx: CustomerContext,
  ): Promise<{ outcome: CartMergeOutcome; command: ReturnType<typeof makeCartMergedFromAnonCommand> | null }> {
    const em = this.emFactory();
    // Look up the source first so the noop_no_anon branch can skip the
    // destination-cart creation. Per the spec, the diagnostic still
    // includes a destinationCartId so the storefront has a stable id to
    // re-read its cart from on next render.
    const anon = await em.findOne(Cart, {
      anonymousCartToken: anonymousToken,
      salesChannelId: ctx.salesChannelId,
      status: 'active',
    });
    if (!anon) {
      const destForNoop = await this.#getOrCreateForCustomerOn(em, ctx);
      return {
        outcome: {
          outcome: 'noop_no_anon',
          movedLineCount: 0,
          summedLineCount: 0,
          destinationCartId: destForNoop.id,
        },
        command: null,
      };
    }

    if (!(await this.#mayCreateCarts(ctx))) {
      const destForSkip = await this.#getOrCreateForCustomerOn(em, ctx);
      return {
        outcome: {
          outcome: 'skipped_permission',
          movedLineCount: 0,
          summedLineCount: 0,
          destinationCartId: destForSkip.id,
        },
        command: null,
      };
    }

    // Detect "the customer's destination cart was newly created right now":
    // peek for an existing active cart row BEFORE calling the get-or-create
    // helper. If absent and the source has items, we will return `adopted`.
    const preExistingDest = await em.findOne(Cart, {
      customerAccountId: ctx.customerAccountId,
      salesChannelId: ctx.salesChannelId,
      status: 'active',
    });
    // Issue #3375 — a basket of an Organization the customer has left is replaced
    // by one of the current Organization, its lines with it.
    const customerCart =
      preExistingDest && !ofAnotherOrganization(preExistingDest, ctx)
        ? preExistingDest
        : await this.#getOrCreateForCustomerOn(em, ctx);

    const anonItems = await em.find(CartItem, { cartId: anon.id });
    const destinationItems = await em.find(CartItem, { cartId: customerCart.id });
    // Copies, priced below and handed to the Command: the merge writes nothing
    // on this manager.
    const priced = new Map<string, CartItem>();
    const copyOf = (item: CartItem, changes: Partial<CartItem>): CartItem => {
      const copy = { ...item, ...changes } as CartItem;
      priced.set(copy.id, copy);
      return copy;
    };
    const lines: Array<{ kind: 'move' | 'sum'; item: CartItem; into?: CartItem }> = [];
    for (const item of anonItems) {
      const equal = destinationItems.find(
        (line) => line.productId === item.productId && (line.variantId ?? null) === (item.variantId ?? null),
      );
      if (equal) {
        // Issue #351 (architect ruling R3) — the one clamp: two lines each within
        // the bound can sum past it, and there is no request to refuse here —
        // failing the sign-in over it would be worse. The summed line is repriced
        // below at the quantity it holds.
        const into = priced.get(equal.id) ?? copyOf(equal, {});
        into.quantity = Math.min(into.quantity + item.quantity, LINE_QUANTITY_MAX);
        lines.push({ kind: 'sum', item, into });
      } else {
        lines.push({ kind: 'move', item, into: copyOf(item, { cartId: customerCart.id }) });
      }
    }
    // A summed line has a new quantity, and a moved line was priced for an
    // anonymous shopper: both take the price this customer may order them at.
    // A line that has none keeps what it holds — the login must not fail over
    // it — and order placement refuses it until the buyer reviews the cart.
    await this.repriceLinesForCustomer(em, ctx, [...priced.values()]);

    const movedLineCount = lines.filter((line) => line.kind === 'move').length;
    const summedLineCount = lines.length - movedLineCount;
    const isNoopEmpty = lines.length === 0;
    const outcome: CartMergeOutcome['outcome'] = isNoopEmpty
      ? 'noop_empty'
      : preExistingDest
        ? 'merged'
        : 'adopted';

    const plans: CartMergeLinePlan[] = lines.map(({ kind, item, into }) =>
      kind === 'sum'
        ? {
            kind,
            itemId: item.id,
            quantity: item.quantity,
            intoItemId: into!.id,
            intoQuantity: into!.quantity,
            price: storedPrice(into!),
          }
        : { kind, itemId: item.id, quantity: item.quantity, price: storedPrice(into!) },
    );
    // Recorded only on observable state-changes on the destination cart
    // (R-08): noop_empty closes the guest basket with no entry.
    const command = makeCartMergedFromAnonCommand({
      anonCartId: anon.id,
      anonToken: anonymousToken,
      destinationCartId: customerCart.id,
      customerAccountId: ctx.customerAccountId,
      lines: plans,
      destinationLines: destinationItems.map((line) => ({ id: line.id, quantity: line.quantity })),
      outcome,
      metadata: {
        sourceAnonTokenHash: createHash('sha256').update(anonymousToken).digest('hex'),
        outcome,
        movedLineCount,
        summedLineCount,
      },
    });
    return {
      outcome: { outcome, movedLineCount, summedLineCount, destinationCartId: customerCart.id },
      command,
    };
  }

  /**
   * Whether the signing-in member's role holds `carts.create` (PR-12). A port
   * refusal propagates: the login hook's caller decides what a failed merge
   * costs the login (feature 037 FR-007), not this read.
   */
  async #mayCreateCarts(ctx: CustomerContext): Promise<boolean> {
    if (!this.permissions) return false;
    return this.permissions.can(
      { customerAccountId: ctx.customerAccountId, organizationId: ctx.organizationId ?? '' },
      'carts.create',
    );
  }

  /**
   * Store on each line the price this customer may order it at now, without
   * flushing — the caller's `em` manages the lines and writes them. A line with
   * no orderable price (unpriced, sold on request only, its product gone, or a
   * product this read cannot see) keeps what it holds; order placement refuses
   * it until the buyer reviews the cart. Used where refusing is not an option:
   * the login merge, and seeding a basket from a past order.
   *
   * Answers the lines the chain refused, by item id, with the reason (issue
   * #166): a reorder leaves them out of the basket and reports them. A line
   * whose product this read cannot see is not in the answer.
   */
  async repriceLinesForCustomer(
    em: EntityManager,
    customer: CustomerContext,
    items: CartItem[],
    /** Issue #3558 — also answer the lines whose variant is missing or gone; the merge keeps them, so it does not ask. `judgeStock`: and the sold-out ones. */
    options: { judgeVariants?: boolean; judgeStock?: boolean } = {},
  ): Promise<Map<string, CartSeedUnorderableLine['reason']>> {
    const refused = new Map<string, CartSeedUnorderableLine['reason']>();
    if (items.length === 0) return refused;
    // `specs/182-related-payers/` FR-111 — the lines take the price of the basket they now sit
    // in: a basket bought for a payer on its terms prices them for the payer (the sign-in merge
    // into such a basket, a reorder seeded into it).
    const basket = await em.findOne(
      Cart,
      { id: items[0]!.cartId },
      { fields: ['id', 'buyingForOrganizationId', 'buyingForTerms'] },
    );
    const pricingCtx = await this.#linePricing.contextFor(em, {
      organizationId: customer.organizationId,
      signedIn: true,
      salesChannelId: customer.salesChannelId,
      customerAccountId: customer.customerAccountId,
      pricingOrganizationId: basket ? payerTermsOf(basket) : null,
    });
    const products = await this.catalogProducts.findByIds([
      ...new Set(items.map((it) => it.productId)),
    ]);
    const productById = new Map(products.map((p) => [p.id, p]));
    // D-287 P0 — every line in one batched resolution.
    const answers = await this.#linePricing.orderablePrices(
      pricingCtx,
      items.flatMap((item) => {
        const product = productById.get(item.productId);
        return product
          ? [
              {
                key: item.id,
                product,
                variantId: item.variantId ?? null,
                quantity: item.quantity,
                agreed: agreementOf(item),
              },
            ]
          : [];
      }),
    );
    const variantCodes = options.judgeVariants ? await lineVariantCodes(this.catalogProducts, items, products) : new Map();
    const soldOut = options.judgeStock
      ? await this.#soldOutLines(
          customer,
          items.map((item) => ({ key: item.id, productId: item.productId, variantId: item.variantId ?? null, quantity: item.quantity })),
        )
      : new Set<string>();
    for (const item of items) {
      const answer = answers.get(item.id);
      if (!answer) continue;
      if (soldOut.has(item.id)) refused.set(item.id, 'out_of_stock');
      if (!answer.ok) refused.set(item.id, answer.reason);
      // Issue #3376 — a set without its products: a reorder leaves it out, whatever it costs.
      const product = productById.get(item.productId);
      if (product && isCompositeProduct(product)) refused.set(item.id, 'composite');
      // Issue #3558 — nor is a variant chosen for the buyer.
      const variantCode = variantCodes.get(item.id);
      if (variantCode) refused.set(item.id, variantCode === 'PRODUCT_VARIANT_REQUIRED' ? 'variant_required' : 'variant_unavailable');
      if (!answer.ok) continue;
      item.unitPrice = answer.unitPrice;
      item.currency = answer.currency;
      item.priceSource = answer.priceSource;
    }
    return refused;
  }

  /**
   * The line's basket is the caller's **and** the one of the channel the caller
   * is on: a customer's basket of another store is not this store's basket, so
   * a line of it is answered like any line the caller does not hold — the same
   * `404 NOT_FOUND` and sentence as a line id that names no line.
   */
  #callerCartOfLine(cart: Cart | null, actor: CartActor): Cart {
    const owned =
      cart !== null &&
      ((actor.customer !== undefined &&
        cart.customerAccountId === actor.customer.customerAccountId) ||
        (actor.anonymousToken !== undefined && cart.anonymousCartToken === actor.anonymousToken));
    // Issue #3375 — nor is a basket of an Organization the caller has left.
    const left = owned && actor.customer !== undefined && ofAnotherOrganization(cart, actor.customer);
    if (owned && !left && cart.salesChannelId === this.#basketChannelOf(actor)) return cart;
    throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Cart item not found.');
  }
}

/**
 * The {@link ProductAudience} a cart operation speaks for (issue #227).
 *
 * An anonymous cart is the anonymous audience — the token in the cookie
 * identifies a basket, not a buyer, and it is minted by asking for one. A
 * signed-in shopper carries their Organization, `null` included: the guest-style
 * accounts of feature 026 have none, and they are exactly the caller
 * `logged_in_only` distinguishes from the public.
 */
export function cartAudience(actor: CartActor): ProductAudience {
  if (!actor.customer) return ANONYMOUS_PRODUCT_AUDIENCE;
  return { organizationId: actor.customer.organizationId, authenticated: true };
}

/**
 * Issue #3375 — a basket of an Organization other than its buyer's current one.
 * A basket or a buyer with no Organization belongs to none and is never so.
 */
function ofAnotherOrganization(cart: Pick<Cart, 'organizationId'>, ctx: CustomerContext): boolean {
  return Boolean(cart.organizationId && ctx.organizationId && cart.organizationId !== ctx.organizationId);
}

/** `401` for a cart operation with neither a customer session nor an anonymous token. */
function assertCartActor(actor: CartActor): void {
  if (actor.customer || actor.anonymousToken) return;
  throw new HttpError(
    401,
    ERROR_CODES.UNAUTHORIZED,
    'Cart requires either a customer session or an anonymous cart token.',
  );
}

/**
 * A batch line's refusal as its outcome: the status, code, message and details it
 * met, nothing else (F1) — the unknown-id answer carries no details, so a line
 * the buyer may not see still discloses nothing.
 */
function failedOutcome(index: number, err: HttpError): CartBatchLineOutcome {
  return {
    index,
    status: 'failed',
    error: {
      status: err.statusCode,
      code: err.code,
      message: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
    },
  };
}

function belowMinimumOutcome(
  index: number,
  rejection: CartBatchRejection,
  productName: string,
): CartBatchLineOutcome {
  return {
    index,
    status: 'below_minimum',
    productId: rejection.productId,
    productName,
    kind: rejection.kind,
    minimum: rejection.minimum,
    ...(rejection.kind === 'packaging_unit' ? { packagingUnitName: rejection.packagingUnitName } : {}),
  };
}

/**
 * Issue #755 — a closed basket's line as the line a member adds now: the
 * product, its variant and packaging unit, and the quantity in the unit it was
 * added in. Nothing else carries over: the price is resolved afresh, and an
 * agreed price belongs to the quote that seeded the line, not to this basket.
 */
function restoredLineInput(line: CartItem): CartBatchLineInput {
  const unit = line.packagingUnitId && line.packagingUnitBaseQuantity ? line.packagingUnitBaseQuantity : null;
  return {
    productId: line.productId,
    ...(line.variantId ? { variantId: line.variantId } : {}),
    ...(unit !== null ? { packagingUnitId: line.packagingUnitId!, quantity: Math.max(1, Math.round(line.quantity / unit)) } : { quantity: line.quantity }),
  };
}

/** The price a line holds, as a line write stores it (issue #2474). */
function storedPrice(line: CartItem): CartLinePrice {
  return { unitPrice: line.unitPrice, currency: line.currency, priceSource: line.priceSource ?? null };
}

/** The stored half of a price answer: what a line is written at (issue #2474). */
function linePrice(answer: Extract<CartLinePriceAnswer, { ok: true }>): CartLinePrice {
  return { unitPrice: answer.unitPrice, currency: answer.currency, priceSource: answer.priceSource };
}

/**
 * `specs/182-related-payers/` FR-111 — the payer whose commercial terms price this basket, or
 * `null` for the buyer's own (and for a payer chosen on the buyer's terms, which prices nothing).
 */
function payerTermsOf(cart: {
  buyingForOrganizationId?: string | null | undefined;
  buyingForTerms?: string | null | undefined;
}): string | null {
  return cart.buyingForTerms === 'payer' ? (cart.buyingForOrganizationId ?? null) : null;
}
