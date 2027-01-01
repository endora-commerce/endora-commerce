// `reply.setCookie` is not on `FastifyReply`: it is a declaration-merging
// augmentation `@fastify/cookie` contributes. Inside `backend/src` that
// augmentation arrived ambiently, through the host's own dependency and its
// `types` graph — so nothing in this module ever named it. A package compiles
// against its own manifest, where an unnamed dependency does not exist, and the
// property simply is not there (TS2339). The import is type-only, so it loads
// the declarations and emits nothing: registering the plugin stays the host's
// job, exactly as before.
import type {} from '@fastify/cookie';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  addCartItemRequestSchema,
  addCartItemsRequestSchema,
  updateCartItemRequestSchema,
  saveCartItemToListSchema,
  cartUpsellsQuerySchema,
  applyCartCouponSchema,
  convertCartToQrSchema,
  setCartBuyingForRequestSchema,
  type CartBuyingForResetReason,
  ERROR_CODES,
  OrganizationCannotTransactError,
  organizationPermissionPreHandler,
  type OrderableLineShortage,
  type OrganizationPermissionPort,
  listingPriceMoney,
  type ListingPricePort,
  type ProductTaxRateResolver,
  type ProductType,
  type CatalogGalleryPort,
  type CatalogProductAvailabilityPort,
  type CatalogProductUrlKeyReadPort,
  type CatalogProductReadPort,
  type CatalogProductRecord,
  type PromotionApplication,
  type CartFullPayload,
  type CartMiniPayload,
  type UpsellsResponse,
  type CouponDropReason,
  requestScopeLanguage,
} from '@endora-commerce/contracts';
import {
  availableRecords,
  quoteLineRecords,
  basketScopeLanguage,
  effectiveKeysAt,
  withBasketOrderRules,
} from './services/cart-availability.js';
import { cartAudience, refuseMoreLinesThanACartHolds, type CartActor, type CartService } from './services/cart-service.js';
import type { CartUpsellService, UpsellPrice } from './services/cart-upsell-service.js';
import type { CartLineStock } from './services/cart-line-stock.js';
import type { CartCouponService } from './services/cart-coupon-service.js';
import type { CartConversionService } from './services/cart-conversion-service.js';
import { lineVariantNames, lineVariantReasons, type LineVariantReason } from './services/cart-line-variants.js';
import type { CartPricingRecompute, RecomputeRefusal } from './services/cart-pricing-recompute.js';
import type { CartBuyingForService } from './services/cart-buying-for.js';

/** What the routes need of *Buying for* (`specs/182-related-payers/`). */
export interface CartBuyingForRoutes extends Pick<CartBuyingForService, 'set' | 'resetIfUnusable' | 'stillUsable'> {
  /** Whether a payer can be named now — `related_payers` present. */
  available(): boolean;
  /** The payer's name for the cart's `buyingFor`. */
  payerName(organizationId: string): Promise<string>;
}
import { agreementOf, type CartLinePricing } from './services/cart-line-pricing.js';
import { productMetaOf, type ProductMeta } from './services/cart-line-meta.js';
import { derivePrimaryCta } from './services/cart-state-machine.js';
import { previousOrganizationOf } from './services/cart-organization-change.js';
import { approvalReturnOf } from './services/cart-approval-return.js';
import { previousRejectionOf } from './services/cart-previous-rejection.js';
import { withDroppedLineMessages } from './services/dropped-line-messages.js';
import {
  evaluateCartViewMinimums,
  toCartMinimumItem,
  type CartLineMinimumView,
} from './services/cart-minimums.js';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Cart } from './entities/cart.entity.js';

import type { CartItem } from './entities/cart-item.entity.js';

import { HttpError } from '@endora-commerce/platform/http';
import { productAudienceOf } from '@endora-commerce/platform/http';
import {
  getResolvedChannel,
  rethrowIfModuleDisabled,
  type RequireCustomerGuard,
} from '@endora-commerce/platform/kernel';
import { cartAmountsView, cartLineAmount, cartSubtotal, cartVatMoney } from './services/cart-money.js';

const ANON_COOKIE = 'b2b_cart_anon';

export interface CartsDeps {
  cartService: CartService;
  /** Which lines an order would be refused for; absent (some rigs), no line says so. */
  lineStock?: Pick<CartLineStock, 'shortagesFor'>;
  /**
   * The customer-session guard, declared on the routes below that validate a
   * body: a declared guard runs before schema validation, a check inside the
   * handler does not.
   */
  requireCustomer: RequireCustomerGuard;
  /**
   * `organizations`' permission port, resolved per request through this thunk
   * (`specs/170-organization-roles/` `contracts/organization-permission-port.md`
   * §5) — the route guards' only way to it, never a captured port.
   */
  organizationPermissions: () => OrganizationPermissionPort;
  /**
   * Feature 027 — Up-sell aggregator. Optional so legacy compositions
   * that haven't yet wired the new service still build successfully;
   * production composition (commerceModule) provides it.
   */
  cartUpsellService?: CartUpsellService;
  /** Issue #3195 — names the basket's buyer to the pricing engine, as for the basket's own lines. */
  cartLinePricing: Pick<CartLinePricing, 'contextFor'>;
  /** Issue #3195 — prices an up-sell as the catalogue's cards are priced. */
  listingPrices: ListingPricePort;
  /**
   * Feature 027 — pushes a cart line into the buyer's named Purchase
   * List. Cross-module call to ShoppingListService.addItem, through
   * `cartShoppingListBridge`, which refuses with 503 `MODULE_DISABLED`
   * naming `shopping_lists` where that module is absent.
   *
   * Required, like the three below (issue #248). They were optional "so
   * legacy compositions still build", and each route answered a missing
   * one with `503` + `NOT_FOUND` + an untranslated token
   * (`shopping_lists_unavailable`, …) — a code contradicting its status,
   * shown to a buyer as a machine string. No composition omits them: the
   * module's own wires all four unconditionally, and an owner that is off
   * answers through its gated port instead, as the translated
   * `MODULE_DISABLED` envelope. The branches were unreachable, and
   * requiring the four is what keeps them that way.
   */
  pushLineToShoppingList: (input: {
    customerAccountId: string;
    organizationId: string | null;
    shoppingListId: string;
    productId: string;
    variantId: string | null;
    quantity: number;
  }) => Promise<void>;
  /**
   * Feature 027 US2 — coupon application service. Also drives the
   * `reevaluateOnRead` auto-drop in the GET handler when a previously-
   * applied code no longer fits the cart. Required — see
   * {@link CartsDeps.pushLineToShoppingList}.
   */
  cartCouponService: CartCouponService;
  /**
   * Feature 027 US3 — three conversions (Cart→QR, QR→Cart, ShoppingList→Cart).
   * Required — see {@link CartsDeps.pushLineToShoppingList}.
   */
  cartConversionService: CartConversionService;
  /**
   * Feature 027 §R5 — re-pricing on read. When wired, every full-cart
   * read calls the helper to refresh `cart_items.unit_price` from the
   * customer's currently resolved price list (Redis-cached for 30 s).
   * The response uses the recomputed prices; the snapshotted column is
   * kept for audit / diff.
   */
  cartPricingRecompute?: CartPricingRecompute;
  /**
   * Issue #436 — each product tax class's VAT rate for this basket, resolved
   * as placement resolves the order's. The full view answers the cart's VAT
   * per rate from it, so a client never derives a gross itself.
   */
  cartTaxRates: ProductTaxRateResolver;
  /**
   * `specs/182-related-payers/` FR-110 — *Buying for*. Absent in a composition without it;
   * `available()` answers whether `related_payers` is present now.
   */
  cartBuyingFor?: CartBuyingForRoutes;
  /**
   * Feature 027 US3 — ShoppingListService.convertToCart bridge for the
   * `POST /api/v1/cart/from-shopping-list/:listId` endpoint. Returns the
   * cart-side append result. Required — see
   * {@link CartsDeps.pushLineToShoppingList}.
   */
  appendShoppingListToCart: (input: {
    customerAccountId: string;
    organizationId: string | null;
    shoppingListId: string;
    /** The channel whose basket the lines go into — the request's. */
    salesChannelId: string;
    /**
     * Issue #1293 — the request's scope language (`CartActor.languageTag`), which
     * the lines are judged in; absent, the channel's default language.
     */
    languageTag?: string;
  }) => Promise<{
    cartId: string;
    appendedLineCount: number;
    /** Feature 155 — `minimum` on a `below_minimum` line. */
    droppedLines: Array<{ productId: string; productName: string; reason: string; minimum?: number }>;
  }>;
  resolveCartActor: (request: FastifyRequest) => {
    /**
     * `organizationRoleId` — the member's role as the auth hook stamped it
     * (research R-15), so the cart answer's approval rule needs no read of the
     * account (FR-080). Absent where a composition does not know it.
     */
    customer?: {
      customerAccountId: string;
      organizationId: string | null;
      organizationRoleId?: string | null;
    };
    anonymousToken?: string;
  };
  emFactory: () => EntityManager;
  /**
   * `catalog`'s product read model (feature 075, Phase C). The cart
   * serializer resolves each line's display name, slug and sku from it; it
   * used to `em.find(Product, …)` against `catalog`'s table, so a switched-off
   * `catalog` still named the products on a cart it had stopped serving.
   */
  catalogProducts: CatalogProductReadPort;
  /**
   * Feature 163 — `catalog`'s availability answer, which the full view marks
   * a line `unavailable` by (FR-006): a product switched off at the basket's
   * (channel, language), outside its window or outside its audience reads as
   * a product with no record.
   */
  catalogAvailability: Pick<CatalogProductAvailabilityPort, 'filterAvailable' | 'effectiveTexts' | 'effectiveOrderRules'>;
  /** Feature 163 (T113a, R28) — the effective URL key per channel language, for the lines' links. */
  catalogUrlKeys: Pick<CatalogProductUrlKeyReadPort, 'effectiveKeys'>;
  /** Issue #3799 — the picture of each line's product. */
  catalogGallery: Pick<CatalogGalleryPort, 'primaryImageUrls'>;
  /**
   * Optional gate — when provided, signed-in customers whose Organization
   * is not `active` (pending_verification / blocked / rejected) cannot add
   * lines to the cart. Anonymous users are always permitted.
   *
   * Feature 026 (US1 / US3). Throws OrganizationCannotTransactError, which
   * the route translates to HTTP 423 with a localized body.
   */
  assertOrganizationCanTransact?: (organizationId: string) => Promise<void>;
  /**
   * Issue #619 — whether this signed-in buyer's basket must be sent for
   * approval before it is ordered: their role lacks
   * `carts.order_without_approval` (`CartApprovalService.submissionRequired`).
   * The cart answers read it to emit `primaryCta: 'submit_for_approval'`; it
   * was hard-wired to `false`, so the storefront never offered the submit and
   * offered checkout instead. `limit` is the Organization's approval limit, which
   * the cart names to a buyer whose role needs approval.
   */
  cartApprovalPolicy: (
    cartId: string,
    buyer: {
      customerAccountId: string;
      organizationId: string;
      organizationRoleId?: string | null;
    },
  ) => Promise<{ required: boolean; limit: CartFullPayload['approvalLimit'] }>;
}

/**
 * The caller of a storefront cart route, on the request's channel: the basket a
 * route addresses is always the one of the channel it is used on
 * (`specs/154-sales-channel-access/`, contracts/basket-attribution.md §1).
 */
function cartActorOnRequestChannel(
  resolveCartActor: CartsDeps['resolveCartActor'],
  request: FastifyRequest,
): CartActor & { salesChannelId: string } {
  const actor = resolveCartActor(request);
  const salesChannelId = getResolvedChannel(request).id;
  // Feature 163 — the basket's scope language. Issue #1011 — the channel
  // language the whole `Accept-Language` asks for (`requestScopeLanguage`, as
  // the catalogue resolves it since #397): the tags in descending `q`, each
  // matched against the channel's languages (exactly, then by base language),
  // else the channel's default. It used to be the header's first tag alone, so
  // `en;q=0.2, pl-PL;q=0.9` asked about English. A content language, so not
  // `request.responseLanguage()`, which words the messages. No header: none,
  // and the basket is asked about at the channel's default, as before.
  const header = request.headers['accept-language'];
  const languageTag =
    header === undefined || header.length === 0
      ? undefined
      : requestScopeLanguage(getResolvedChannel(request), header);
  return {
    ...(actor.customer ? { customer: { ...actor.customer, salesChannelId } } : {}),
    ...(actor.anonymousToken
      ? { anonymousToken: actor.anonymousToken, anonymousSalesChannelId: salesChannelId }
      : {}),
    ...(languageTag !== undefined ? { languageTag } : {}),
    salesChannelId,
  };
}

/**
 * Cart routes — open to anonymous users too. The resolver picks the right
 * cart based on (authenticated session, anonymous cookie, neither), on the
 * request's channel.
 *
 * Anonymous callers receive a Set-Cookie for `b2b_cart_anon` on first add so
 * later requests target the same cart — and a new one when the cookie they hold
 * names a basket of another channel.
 */
export async function registerCartRoutes(app: FastifyInstance, deps: CartsDeps): Promise<void> {
  const { cartService, emFactory } = deps;
  const { assertOrganizationCanTransact } = deps;
  const resolveCartActor = (request: FastifyRequest) =>
    cartActorOnRequestChannel(deps.resolveCartActor, request);

  /**
   * `specs/170-organization-roles/` `contracts/storefront-api.md` §5 (FR-030,
   * FR-040): a signed-in member whose role lacks `carts.create` is refused
   * every basket mutation and every builder of a basket, `403
   * ORGANIZATION_PERMISSION_REQUIRED`, before the handler runs. The routes a
   * guest uses today take the guard with `guests: 'pass'` — a guest keeps the
   * guest basket, unjudged (owner ruling PR-4, research R-35); the builders,
   * which need a session, take it after `requireCustomer`. Reading the basket
   * stays open (R-5).
   */
  const createsCartsOrGuest = organizationPermissionPreHandler(deps.organizationPermissions, 'carts.create', {
    guests: 'pass',
  });
  const createsCarts = [
    deps.requireCustomer,
    organizationPermissionPreHandler(deps.organizationPermissions, 'carts.create'),
  ];
  /**
   * The gates naming another module's code (T137): saving a line to a list
   * is a `shopping_lists.create` action, turning the basket into a quote
   * request a `quote_requests.create` one, and building a basket from a list
   * needs `shopping_lists.convert`, judged before `carts.create` — two guards,
   * never a combined code.
   */
  const createsShoppingLists = [
    deps.requireCustomer,
    organizationPermissionPreHandler(deps.organizationPermissions, 'shopping_lists.create'),
  ];
  const createsQuoteRequests = [
    deps.requireCustomer,
    organizationPermissionPreHandler(deps.organizationPermissions, 'quote_requests.create'),
  ];
  const convertsShoppingListsToCarts = [
    deps.requireCustomer,
    organizationPermissionPreHandler(deps.organizationPermissions, 'shopping_lists.convert'),
    organizationPermissionPreHandler(deps.organizationPermissions, 'carts.create'),
  ];

  /**
   * The basket a read addresses, or `null` for none: a customer's is created on
   * first read as it always was; an anonymous token names no basket on a
   * channel its basket is not of.
   */
  /**
   * A cart answer with the primary CTA the buyer's approval policy gives it
   * (issue #619). Only a `not_required` basket that would otherwise read
   * `checkout` can change, so every other answer skips the policy read.
   *
   * Issue #650 — and, for a signed-in buyer, with the rejection of their
   * previous basket on the channel (`previousRejectionOf`), which no state of
   * this basket can carry. A basket whose own approval was withdrawn or returned
   * says that instead (`approvalReturnOf`). Issue #3375 — and with what was carried over from
   * the basket of an Organization they have left.
   */
  const answer = async (
    request: FastifyRequest,
    actor: {
      customer?: {
        customerAccountId: string;
        organizationId: string | null;
        organizationRoleId?: string | null;
      };
    },
    payload: CartFullPayload,
  ): Promise<{ data: CartFullPayload }> => {
    const customer = actor.customer;
    let { primaryCta, approvalLimit } = payload;
    if (
      primaryCta === 'checkout' &&
      payload.approvalStatus === 'not_required' &&
      payload.id &&
      customer?.organizationId
    ) {
      const { required, limit } = await deps.cartApprovalPolicy(payload.id, {
        customerAccountId: customer.customerAccountId,
        organizationId: customer.organizationId,
        organizationRoleId: customer.organizationRoleId ?? null,
      });
      approvalLimit = limit;
      primaryCta = derivePrimaryCta({
        status: payload.status,
        approvalStatus: payload.approvalStatus,
        requiresApproval: required,
      });
    }
    const inApproval = payload.approvalStatus === 'pending' || primaryCta === 'submit_for_approval';
    const approvalReturn = customer && inApproval ? await approvalReturnOf(emFactory(), payload) : null;
    // A basket that was approved answers for itself, not for the one rejected before it.
    const previousRejection = customer && !approvalReturn ? await previousRejectionOf(emFactory(), payload) : null;
    const previousOrganization = customer ? await previousOrganizationOf(emFactory(), payload.id) : null;
    return {
      data: {
        ...payload,
        primaryCta,
        // Issue #2143 — their lines are kept as codes and worded for this reader.
        previousRejection: previousRejection && {
          ...previousRejection,
          skippedLines: await withDroppedLineMessages(request, previousRejection.skippedLines),
        },
        previousOrganization: previousOrganization && {
          ...previousOrganization,
          skippedLines: await withDroppedLineMessages(request, previousOrganization.skippedLines),
        },
        approvalReturn,
        approvalLimit,
      },
    };
  };

  const basketFor = async (actor: ReturnType<typeof resolveCartActor>): Promise<Cart | null> => {
    if (actor.customer) return cartService.getOrCreateForCustomer(actor.customer);
    if (actor.anonymousToken) {
      return cartService.getOrCreateForAnon(emFactory(), actor.anonymousToken, actor.salesChannelId);
    }
    return null;
  };

  /**
   * Refuses to mutate a cart when the signed-in Customer's Organization is
   * not active. Anonymous carts are always permitted (no Organization is
   * attached to them).
   */
  const guardOrganizationTransact = async (actor: {
    customer?: { customerAccountId: string; organizationId: string | null };
  }): Promise<void> => {
    if (!assertOrganizationCanTransact) return;
    if (!actor.customer) return;
    // No-org Customer accounts (feature 026 US2) bypass the gate — they
    // already use platform defaults and have no Organization status to fail
    // against. Cart-add stays open.
    if (!actor.customer.organizationId) return;
    try {
      await assertOrganizationCanTransact(actor.customer.organizationId);
    } catch (err) {
      if (err instanceof OrganizationCannotTransactError) {
        throw new HttpError(
          423,
          ERROR_CODES.FORBIDDEN,
          'Your Organization cannot transact in its current status.',
          { code: 'organization_cannot_transact', status: err.status },
        );
      }
      throw err;
    }
  };

  app.get<{ Querystring: { view?: string } }>('/api/v1/cart', async (request) => {
    const actor = resolveCartActor(request);
    const cart = await basketFor(actor);
    if (!cart) {
      return request.query?.view === 'mini'
        ? { data: emptyMiniCart() }
        : { data: emptyCart() };
    }

    // Feature 027 FR-007 — mini-cart payload. Skips re-pricing-on-read,
    // skips coupon re-evaluation, and emits the lightweight serializer
    // (no per-line `unavailable*`, no `droppedLines`, no
    // `couponDroppedThisRead`). The mini endpoint is on the storefront's
    // hot path (every header render) so the heavy work is intentionally
    // deferred to the full view.
    if (request.query?.view === 'mini') {
      return { data: serializeCartMini(cart, await cartService.getItems(cart.id)) };
    }
    return fullCartView(request, actor, cart);
  });

  /**
   * `specs/182-related-payers/` FR-110, FR-113 — *Buying for*: set or clear the payer whose
   * terms price this cart, and answer the repriced cart with what changed. The link decides
   * the terms; the client names a payer and nothing else (FR-111).
   */
  app.put(
    '/api/v1/cart/buying-for',
    { preHandler: createsCarts, schema: { body: setCartBuyingForRequestSchema } },
    async (request) => {
      const actor = resolveCartActor(request);
      const body = setCartBuyingForRequestSchema.parse(request.body);
      const buyingFor = deps.cartBuyingFor;
      // FR-001 — with `related_payers` absent there is no payer to buy for: not found.
      if (!buyingFor || (body.payerOrganizationId !== null && !buyingFor.available())) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Not found.');
      }
      const customer = actor.customer;
      if (!customer?.organizationId) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Not found.');
      await guardOrganizationTransact(actor);
      const cart = await basketFor(actor);
      if (!cart) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Not found.');
      // RP-19 (b) — the promotions the switch adds and removes are the cart's own answer before
      // and after (`fullCartView`: the same totals basis, line VAT included), never a parallel
      // evaluation that could judge a minimum spend differently.
      const before = (await fullCartView(request, actor, cart)).data.appliedPromotions;
      const { repricing } = await buyingFor.set({
        cartId: cart.id,
        subject: {
          buyerOrganizationId: customer.organizationId,
          customerAccountId: customer.customerAccountId,
          salesChannelId: actor.salesChannelId,
        },
        payerOrganizationId: body.payerOrganizationId,
      });
      const fresh = await basketFor(actor);
      const view = await fullCartView(request, actor, fresh ?? cart);
      const ids = (list: ReadonlyArray<{ promotionId: string }>) => new Set(list.map((p) => p.promotionId));
      const [beforeIds, afterIds] = [ids(before), ids(view.data.appliedPromotions)];
      const named = (p: { promotionId: string }) => ({ promotionId: p.promotionId, name: null });
      return {
        data: {
          ...view.data,
          repricing: {
            ...repricing,
            promotionsAdded: view.data.appliedPromotions.filter((p) => !beforeIds.has(p.promotionId)).map(named),
            promotionsRemoved: before.filter((p) => !afterIds.has(p.promotionId)).map(named),
          },
        },
      };
    },
  );

  /**
   * The reply of a changed or removed line and of the coupon writes: the basket as its next read shows it,
   * with the discount and the VAT (issue #3293). Where that read will drop the basket's payer, the
   * reply is the short form at the stored prices: it asks for none of the payer's any more.
   */
  async function basketAfterWrite(request: FastifyRequest, actor: ReturnType<typeof resolveCartActor>, cart: Cart) {
    if (cart.buyingForOrganizationId && actor.customer?.organizationId && deps.cartBuyingFor) {
      const usable = await deps.cartBuyingFor.stillUsable(cart, {
        buyerOrganizationId: actor.customer.organizationId,
        customerAccountId: actor.customer.customerAccountId,
        salesChannelId: actor.salesChannelId,
      });
      if (!usable) return answer(request, actor, serializeCart(cart, await cartService.getItems(cart.id)));
    }
    return fullCartView(request, actor, cart, { settles: false });
  }

  /**
   * The full cart view (`GET /api/v1/cart`), shared with the writes. A read settles the basket: it
   * drops a coupon that no longer applies and a *Buying for* that stopped being usable, and says so
   * once. With `settles: false` both are left to the next read, which shows the buyer the notice.
   */
  async function fullCartView(
    request: FastifyRequest,
    actor: ReturnType<typeof resolveCartActor>,
    cart: Cart,
    { settles = true }: { settles?: boolean } = {},
  ): Promise<{ data: CartFullPayload }> {
    // `specs/182-related-payers/` FR-116 — a cart whose *Buying for* stopped being usable, or
    // whose link turned to the buyer's terms, returns to the buyer's own context on this read,
    // repriced, and says why.
    let buyingForReset: { reason: CartBuyingForResetReason } | null = null;
    if (settles && cart.buyingForOrganizationId && actor.customer?.organizationId && deps.cartBuyingFor) {
      const reset = await deps.cartBuyingFor.resetIfUnusable({
        cartId: cart.id,
        subject: {
          buyerOrganizationId: actor.customer.organizationId,
          customerAccountId: actor.customer.customerAccountId,
          salesChannelId: actor.salesChannelId,
        },
      });
      if (reset) {
        buyingForReset = { reason: reset.reason };
        cart.buyingForOrganizationId = null;
        cart.buyingForTerms = null;
        // The reset is a change of payer, which an approval covers (`resetIfUnusable`).
        cart.approvalStatus = reset.approvalStatus;
        cart.submittedForApprovalAt = reset.submittedForApprovalAt;
      }
    }
    const items = await cartService.getItems(cart.id);
    const payerTerms = cart.buyingForTerms === 'payer' ? (cart.buyingForOrganizationId ?? null) : null;

    // Resolve per-line display name + slug so the storefront does not
    // have to fan out one fetch per line. Bulk lookup keyed by
    // productId; the name is in the response's language (the same answer
    // an error sentence is translated into), with `pickLocalized`'s fallback
    // chain behind it.
    const preferredLanguage = await request.responseLanguage();
    // Feature 155 (R11, D7) — the same records also feed the minimum flags, so
    // this read is no longer wrapped in a tolerant `catch`. It used to fall back
    // to empty meta on any failure, which for the flags is the fail-open answer
    // FR-037 rules out: a cart that hides a below-minimum line because the
    // catalogue did not answer. A failed read now fails the view; a product row
    // that is simply gone is not a failure — its line reads `unavailable`.
    const records = await loadCartProducts(deps.catalogProducts, items.map((it) => it.productId));
    // Feature 163 (FR-006) — a line whose product is no longer available here
    // stays in the basket and reads `unavailable`; its name stays known.
    const products = await availableRecords(deps.catalogAvailability, records, {
      channelId: actor.salesChannelId,
      languageCode: basketScopeLanguage(actor.salesChannelId, actor.languageTag),
      audience: cartAudience(actor),
    });
    // Feature 163 (FR-017 d) — each line named as the storefront shows the
    // product in this basket's (channel, language), not in the baseline alone.
    const effectiveTexts = await deps.catalogAvailability.effectiveTexts(
      records.map((p) => p.id),
      {
        channelId: actor.salesChannelId,
        languageCode: basketScopeLanguage(actor.salesChannelId, actor.languageTag),
      },
    );
    // Feature 163 (S1 = A) — an unavailable line keeps its name and SKU and
    // loses its slug: its product page answers 404 here.
    // Feature 163 (T113a, R28) — an available line links to its effective key here.
    const productMeta = productMetaOf(
      records,
      preferredLanguage,
      new Set(products.map((p) => p.id)),
      new Map([...effectiveTexts].map(([id, text]) => [id, text.name])),
      await effectiveKeysAt(
        deps.catalogUrlKeys,
        products.map((p) => p.id),
        actor.salesChannelId,
        basketScopeLanguage(actor.salesChannelId, actor.languageTag),
      ),
      // Issue #3799 — one read for every line, of the products shown here only: the gallery
      // applies no audience of its own.
      await deps.catalogGallery.primaryImageUrls(
        products.map((p) => p.id),
        actor.salesChannelId ?? null,
        basketScopeLanguage(actor.salesChannelId, actor.languageTag),
      ),
    );
    // Spec 202 FR-090 (D21) — a line an accepted quote keeps, whose product only the channel's
    // website rule leaves out, reads available and is judged on its minimums; it is not in
    // `products`, so `productMeta` above gives it no link (FR-051).
    const quoteLineProducts = await quoteLineRecords(deps.catalogAvailability, records, products, items, cart.sourceQuoteRequestId, {
      channelId: actor.salesChannelId,
      languageCode: basketScopeLanguage(actor.salesChannelId, actor.languageTag),
      audience: cartAudience(actor),
    });
    // Feature 163 (FR-100) — the minimums of the basket's channel, flagged and reported.
    const minimumViews = await evaluateCartViewMinimums(
      deps.catalogProducts,
      { sourceQuoteRequestId: cart.sourceQuoteRequestId ?? null },
      items.map(toCartMinimumItem),
      await withBasketOrderRules(deps.catalogAvailability, [...products, ...quoteLineProducts], actor.salesChannelId),
    );

    // Issue #3558 — a line stored before a variant was asked for, or whose variant was deleted,
    // stays and says so; placement refuses it.
    const variantReasons = await lineVariantReasons(deps.catalogProducts, items, records);
    const variantNames = await lineVariantNames(
      deps.catalogProducts,
      items,
      basketScopeLanguage(actor.salesChannelId, actor.languageTag) ?? preferredLanguage,
    );

    // What the placement would refuse for its stock, said on the line before the order is placed.
    const shortages =
      (await deps.lineStock?.shortagesFor(
        { salesChannelId: actor.salesChannelId, organizationId: cart.organizationId },
        items.map((it) => ({ key: it.id, productId: it.productId, variantId: it.variantId ?? null, quantity: it.quantity })),
      )) ?? new Map<string, OrderableLineShortage>();

    // Feature 027 §R5 — re-pricing on read (FR-008), through the chain
    // placement charges by (issue #168): the agreed price, the price list, the
    // Product's own price, and a refusal for a line placement would refuse.
    let recomputedPrices: Map<string, { amount: number; currency: string }> | null = null;
    let pricingRefusals: Map<string, RecomputeRefusal> | null = null;
    if (deps.cartPricingRecompute && items.length > 0) {
      try {
        const lines = items.map((it) => ({
          cartItemId: it.id,
          productId: it.productId,
          variantId: it.variantId ?? null,
          quantity: it.quantity,
          agreed: agreementOf(it),
        }));
        const resolved = await deps.cartPricingRecompute.recompute(
          {
            cartId: cart.id,
            organizationId: cart.organizationId ?? null,
            // The basket was looked up on this channel, so it is the basket's.
            salesChannelId: actor.salesChannelId,
            // D-287 P0 — the customer's own group, as on the add path.
            customerAccountId: cart.customerAccountId ?? null,
            // `specs/182-related-payers/` FR-111 — on the payer's terms, priced as the payer.
            pricingOrganizationId: payerTerms,
          },
          lines,
        );
        recomputedPrices = new Map(
          resolved
            .filter((r) => r.amount !== null)
            .map((r) => [r.cartItemId, { amount: r.amount as number, currency: r.currency }]),
        );
        pricingRefusals = new Map(
          resolved
            .filter((r) => r.amount === null && r.refusal)
            .map((r) => [r.cartItemId, r.refusal as RecomputeRefusal]),
        );
      } catch (err) {
        // The tolerance is narrow and stays: a resolver hiccup on one read must
        // not take the whole cart down, and the snapshotted unit price is a
        // figure the platform actually quoted.
        //
        // What it may not absorb is the presence answer (issue #124). `carts`
        // declares `price_lists` a hard dependency, so an absent one fails
        // closed — and this `catch` was quietly deciding the opposite: it
        // rendered every line at its snapshot with `price_lists` switched off
        // and said nothing, so the buyer read prices from a module the platform
        // was refusing to serve and found out at checkout.
        rethrowIfModuleDisabled(err);
        request.log.warn({ err, cartId: cart.id }, 'cart repricing failed; rendering snapshots');
        recomputedPrices = null;
        pricingRefusals = null;
      }
    }

    // Issue #436 — each line's VAT rate, as placement resolves it. The
    // breakdown is the order's figure or none: a failed resolution answers
    // `vat: null` and the storefront shows the net, never a rate it invented.
    // Resolved before the coupon re-evaluation, whose minimum spend compares
    // the gross (issue #1396).
    const taxRates = await lineTaxRates(deps, request, cart, items, records);
    // Feature 027 US2 / FR-014 — re-evaluate the applied coupon on every
    // read. If a previously-valid code is no longer eligible (e.g. the
    // cart fell below min spend after a line removal), drop it silently
    // on the cart record and surface `couponDroppedThisRead` so the
    // storefront banner can inform the buyer.
    let couponDroppedThisRead: { code: string; reason: CouponDropReason } | null = null;
    if (settles && cart.appliedPromotionCode && items.length > 0) {
      try {
        const result = await deps.cartCouponService.reevaluateOnRead(cart, items, taxRates);
        if (result.dropped) {
          couponDroppedThisRead = result.dropped;
        }
      } catch (err) {
        // Never block a cart read on a coupon-engine hiccup — but an absent
        // `promotions` is not a hiccup (issue #124). Swallowing it charged the
        // buyer the undiscounted total while the cart went on showing the code.
        rethrowIfModuleDisabled(err);
        couponDroppedThisRead = null;
      }
    }
    // Feature 045 — compute the real discount + per-promotion breakdown on
    // read so the cart shows applied promotions (FR-031/FR-033). Never block
    // a cart read on a promotion-engine hiccup.
    let application: PromotionApplication | null = null;
    if (items.length > 0) {
      try {
        // Issue #1350 — with the rates placement charges, so a percent-off or
        // free-unit promotion reads the gross the order will discount.
        application = await deps.cartCouponService.computeApplication(cart, items, taxRates);
      } catch (err) {
        // Same rule as the coupon re-evaluation above: a hiccup degrades to "no
        // breakdown", an absent `promotions` does not degrade at all.
        rethrowIfModuleDisabled(err);
        application = null;
      }
    }
    return answer(
      request,
      actor,
      serializeCart(
        cart,
        items,
        recomputedPrices,
        couponDroppedThisRead,
        productMeta,
        application,
        minimumViews,
        pricingRefusals,
        taxRates,
        cart.buyingForOrganizationId && cart.buyingForTerms && deps.cartBuyingFor
          ? {
              organizationId: cart.buyingForOrganizationId,
              name: await deps.cartBuyingFor.payerName(cart.buyingForOrganizationId),
              terms: cart.buyingForTerms,
            }
          : null,
        buyingForReset,
        variantReasons,
        variantNames,
        shortages,
      ),
    );
  }

  /**
   * Who adds a line. If neither side identified, mint an anonymous token and echo it back —
   * and the same for a token whose basket is another channel's: the token is
   * unique across baskets, so it can start none here, and the first write on
   * this channel starts a basket under a new one (contract §1).
   */
  const addingActor = async (request: FastifyRequest, reply: FastifyReply): Promise<ReturnType<typeof resolveCartActor>> => {
    let actor = resolveCartActor(request);
    const mintAnonymousToken =
      !actor.customer &&
      (!actor.anonymousToken ||
        !(await cartService.anonymousTokenUsableOn(actor.anonymousToken, actor.salesChannelId)));
    if (mintAnonymousToken) {
      const token = `anon-${crypto.randomUUID()}`;
      reply.setCookie(ANON_COOKIE, token, { path: '/', sameSite: 'lax', httpOnly: true });
      // Issue #1011 — the new actor keeps the request's language: dropping it
      // judged a visitor's first add in the channel's default language.
      actor = {
        anonymousToken: token,
        anonymousSalesChannelId: actor.salesChannelId,
        ...(actor.languageTag !== undefined ? { languageTag: actor.languageTag } : {}),
        salesChannelId: actor.salesChannelId,
      };
    }
    await guardOrganizationTransact(actor);
    return actor;
  };

  // Issue #3558 — the members of a set: one that cannot be ordered refuses all of them, so a variant
  // deleted meanwhile leaves no half of a set in the basket.
  app.post(
    '/api/v1/cart/items/batch',
    { preHandler: createsCartsOrGuest, schema: { body: addCartItemsRequestSchema } },
    async (request, reply) => {
      const { lines } = addCartItemsRequestSchema.parse(request.body);
      // Guests may call this: a request too large for any basket reads nothing and starts none.
      refuseMoreLinesThanACartHolds(lines.length);
      const actor = await addingActor(request, reply);
      const result = await cartService.addItems(
        actor,
        lines.map((line) => ({
          productId: line.productId,
          ...(line.variantId ? { variantId: line.variantId } : {}),
          quantity: line.quantity,
          ...(line.packagingUnitId ? { packagingUnitId: line.packagingUnitId } : {}),
        })),
        { onLineError: 'throw', onBelowMinimum: 'throw', language: await request.responseLanguage() },
      );
      return answer(request, actor, serializeCart(result.cart, result.items));
    },
  );

  app.post(
    '/api/v1/cart/items',
    { preHandler: createsCartsOrGuest, schema: { body: addCartItemRequestSchema } },
    async (request, reply) => {
      const actor = await addingActor(request, reply);
      const body = addCartItemRequestSchema.parse(request.body);
      const language = await request.responseLanguage();
      const result = await cartService.addItem(
        actor,
        {
          productId: body.productId,
          ...(body.variantId ? { variantId: body.variantId } : {}),
          quantity: body.quantity,
          ...(body.packagingUnitId ? { packagingUnitId: body.packagingUnitId } : {}),
        },
        { language },
      );
      // The short form (issue #3293): what follows an add reads the line count only, so the full
      // basket here would be a cost no page needs.
      return answer(request, actor, serializeCart(result.cart, result.items));
    },
  );

  app.patch<{ Params: { itemId: string } }>(
    '/api/v1/cart/items/:itemId',
    { preHandler: createsCartsOrGuest, schema: { body: updateCartItemRequestSchema } },
    async (request) => {
      const actor = resolveCartActor(request);
      const body = updateCartItemRequestSchema.parse(request.body);
      const language = await request.responseLanguage();
      const result = await cartService.updateItem(
        actor,
        request.params.itemId,
        body.quantity,
        { language },
      );
      return basketAfterWrite(request, actor, result.cart);
    },
  );

  app.delete<{ Params: { itemId: string } }>(
    '/api/v1/cart/items/:itemId',
    { preHandler: createsCartsOrGuest },
    async (request) => {
      const actor = resolveCartActor(request);
      const result = await cartService.removeItem(actor, request.params.itemId);
      return basketAfterWrite(request, actor, result.cart);
    },
  );

  // ── Feature 027 — new endpoints (touch / save-to-shopping-list / upsells)

  /**
   * Explicit "buyer opened the cart page" ping. Bumps last_activity_at;
   * reactivates an abandoned cart back to active. No-op on missing cart
   * (no error — the storefront calls this on every cart-page mount).
   */
  app.post('/api/v1/cart/touch', async (request, reply) => {
    const actor = resolveCartActor(request);
    if (!actor.customer && !actor.anonymousToken) {
      reply.code(204);
      return null;
    }
    await cartService.touch(actor);
    reply.code(204);
    return null;
  });

  /**
   * Push one cart line into the named Purchase List. Cross-module call
   * goes through `pushLineToShoppingList`; with `shopping_lists` absent it
   * answers 503 `MODULE_DISABLED` naming the module, so the storefront
   * surfaces "feature unavailable" instead of silently dropping.
   */
  app.post<{ Params: { itemId: string } }>(
    '/api/v1/cart/items/:itemId/save-to-shopping-list',
    { preHandler: createsShoppingLists, schema: { body: saveCartItemToListSchema } },
    async (request, reply) => {
      const actor = resolveCartActor(request);
      if (!actor.customer) {
        throw new HttpError(
          401,
          ERROR_CODES.UNAUTHORIZED,
          'Sign-in required to save to a shopping list.',
        );
      }
      const body = saveCartItemToListSchema.parse(request.body);
      // The same lines `PATCH` / `DELETE /api/v1/cart/items/:itemId` accept: a
      // line of the caller's basket on the request's channel. Any other id
      // answers 404 like one that names no line, and the list is not touched.
      const item = await cartService.getCallerLine(actor, request.params.itemId);
      await deps.pushLineToShoppingList({
        customerAccountId: actor.customer.customerAccountId,
        organizationId: actor.customer.organizationId,
        shoppingListId: body.shoppingListId,
        productId: item.productId,
        variantId: item.variantId ?? null,
        quantity: item.quantity,
      });
      reply.code(204);
      return null;
    },
  );

  /**
   * Apply (or replace, or clear) the active coupon code on the cart.
   * Returns the recomputed full cart on success; HTTP 422 with a
   * reason-specific body on rejection.
   */
  app.post(
    '/api/v1/cart/coupon',
    { preHandler: createsCartsOrGuest, schema: { body: applyCartCouponSchema } },
    async (request) => {
      const actor = resolveCartActor(request);
      if (!actor.customer && !actor.anonymousToken) {
        throw new HttpError(
          401,
          ERROR_CODES.UNAUTHORIZED,
          'Cart not found.',
        );
      }
      // A token of another channel's basket names no basket here: nothing to
      // apply a code to.
      const cart = await basketFor(actor);
      if (!cart) {
        throw new HttpError(422, ERROR_CODES.CART_EMPTY, 'cart_empty');
      }
      const items = await cartService.getItems(cart.id);
      if (items.length === 0) {
        throw new HttpError(422, ERROR_CODES.CART_EMPTY, 'cart_empty');
      }
      const body = applyCartCouponSchema.parse(request.body);
      // Issue #1396 — the minimum spend compares the gross, at the rates the
      // read and placement charge.
      const taxRates = await lineTaxRates(
        deps,
        request,
        cart,
        items,
        await loadCartProducts(deps.catalogProducts, items.map((it) => it.productId)),
      );
      const result = await deps.cartCouponService.apply(cart, body.code, taxRates);
      if (result.outcome === 'dropped') {
        // Issue #231 — the discriminator goes in **both** fields, and the
        // duplication is the point.
        //
        // `reason` is what the published contract carries
        // (`couponFailureBodySchema` in `packages/contracts/src/carts.ts`) and
        // what the storefront branches on. `code` is what the envelope's
        // `refusalToken` reads (`src/http/error-envelope.ts`) to build
        // `errors.CART_COUPON_REJECTED.<token>` — the keys this module's bundle
        // files the seven written reason sentences under. Spelling the
        // discriminator only `reason` is why every one of them was dead: a
        // buyer under the minimum spend was shown the generic refusal while a
        // translated sentence telling them what to do about it sat unread.
        //
        // Additive on purpose. Renaming `reason` to `code` would be one field
        // instead of two and would break a shape two schemas already publish.
        const detailsBody: Record<string, unknown> = {
          code: result.reason,
          reason: result.reason,
        };
        if ('shortfall' in result && result.shortfall) {
          detailsBody['shortfall'] = result.shortfall;
        }
        throw new HttpError(
          422,
          ERROR_CODES.CART_COUPON_REJECTED,
          'CART_COUPON_REJECTED',
          detailsBody,
        );
      }
      // Issue #3293 — the basket as its next read shows it, with the discount.
      return basketAfterWrite(request, actor, cart);
    },
  );

  /**
   * Convenience alias for `POST /api/v1/cart/coupon` with `code=null`.
   */
  app.delete('/api/v1/cart/coupon', { preHandler: createsCartsOrGuest }, async (request) => {
    const actor = resolveCartActor(request);
    if (!actor.customer && !actor.anonymousToken) {
      throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Cart not found.');
    }
    const cart = await basketFor(actor);
    if (!cart) return { data: emptyCart() };
    await deps.cartCouponService.clear(cart);
    return basketAfterWrite(request, actor, cart);
  });

  // ── Feature 027 US3 — three conversions

  /**
   * Cart → Quote Request. Refuses on an empty cart or unauthenticated
   * caller. Source cart flips to `completed` with
   * `converted_to_quote_request_id` set.
   */
  app.post(
    '/api/v1/cart/convert-to-quote-request',
    { preHandler: createsQuoteRequests, schema: { body: convertCartToQrSchema } },
    async (request) => {
      const actor = resolveCartActor(request);
      if (!actor.customer) {
        throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Sign-in required.');
      }
      // D-178 — an invariant, not a business state; see
      // `routes.organization.ts`'s twin.
      if (!actor.customer.organizationId) {
        throw new HttpError(
          500,
          ERROR_CODES.INTERNAL,
          'Invariant violated: a customer account has no Organization (Principle XI).',
        );
      }
      const cart = await cartService.getOrCreateForCustomer(actor.customer);
      const body = convertCartToQrSchema.parse(request.body ?? {});
      const result = await deps.cartConversionService.convertToQuoteRequest(
        cart,
        {
          customerAccountId: actor.customer.customerAccountId,
          organizationId: actor.customer.organizationId,
        },
        body.note,
        {
          language: await request.responseLanguage(),
          ...(actor.languageTag !== undefined ? { languageTag: actor.languageTag } : {}),
        },
      );
      return {
        data: {
          quoteRequestId: result.quoteRequestId,
          cartId: result.cartId,
          quoteRequestSlug: result.quoteRequestId,
        },
      };
    },
  );

  /**
   * Quote Request → Cart. Re-prices from the customer's current list;
   * unavailable / no-price lines are dropped and returned to the
   * caller.
   */
  app.post<{ Params: { quoteRequestId: string } }>(
    '/api/v1/cart/from-quote-request/:quoteRequestId',
    { preHandler: createsCarts },
    async (request) => {
      const actor = resolveCartActor(request);
      if (!actor.customer) {
        throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Sign-in required.');
      }
      const language = await request.responseLanguage();
      const result = await deps.cartConversionService.createCartFromQuoteRequest(
        request.params.quoteRequestId,
        actor.customer,
        // Issue #1293 — the lines judged in the request's scope language.
        { language, ...(actor.languageTag !== undefined ? { languageTag: actor.languageTag } : {}) },
      );
      return { data: { ...result, droppedLines: await withDroppedLineMessages(request, result.droppedLines) } };
    },
  );

  /**
   * Shopping List → Cart. Delegates to ShoppingListService.convertToCart
   * through `cartShoppingListBridge`.
   */
  app.post<{ Params: { shoppingListId: string } }>(
    '/api/v1/cart/from-shopping-list/:shoppingListId',
    { preHandler: convertsShoppingListsToCarts },
    async (request) => {
      const actor = resolveCartActor(request);
      if (!actor.customer) {
        throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Sign-in required.');
      }
      const result = await deps.appendShoppingListToCart({
        customerAccountId: actor.customer.customerAccountId,
        organizationId: actor.customer.organizationId,
        shoppingListId: request.params.shoppingListId,
        salesChannelId: actor.salesChannelId,
        ...(actor.languageTag !== undefined ? { languageTag: actor.languageTag } : {}),
      });
      return { data: { ...result, droppedLines: await withDroppedLineMessages(request, result.droppedLines) } };
    },
  );

  /**
   * Up-sell strip for the full cart view. Aggregator over Catalog's
   * `product_links` (kind = 'up_sell'); excludes products already in
   * the cart; ranks by match-count desc, tie-break oldest-first.
   */
  app.get('/api/v1/cart/upsells', async (request): Promise<UpsellsResponse> => {
    if (!deps.cartUpsellService) {
      return { data: [] };
    }
    const actor = resolveCartActor(request);
    const cart = await basketFor(actor);
    if (!cart) return { data: [] };
    const parsed = cartUpsellsQuerySchema.parse(request.query ?? {});
    const limit = parsed.limit ?? 12;
    const candidates = await deps.cartUpsellService.forCart(cart.id, limit, productAudienceOf(request), {
      channelId: actor.salesChannelId,
      languageCode: basketScopeLanguage(actor.salesChannelId, actor.languageTag),
    }, (productTypes) => basketTaxRates(deps, request, cart, productTypes), (products) => basketUnitPrices(deps, request, actor.salesChannelId, cart, products));
    return { data: candidates };
  });
}

/**
 * The reply for a caller with no basket on this channel. Typed by the contract
 * like the serialisers below (issue #128): a field the contract requires and
 * this literal stops answering is a compile error.
 */
function emptyCart(): CartFullPayload {
  return {
    id: null,
    customerAccountId: null,
    organizationId: null,
    salesChannelId: null,
    anonymousCartToken: null,
    status: 'active' as const,
    approvalStatus: 'not_required' as const,
    items: [],
    itemCount: 0,
    subtotal: { amount: 0, currency: 'PLN' },
    discount: null,
    appliedPromotions: [],
    grandTotal: { amount: 0, currency: 'PLN' },
    primaryCta: 'checkout' as const,
    droppedLines: [],
    couponDroppedThisRead: null,
    createdAt: null,
    updatedAt: null,
    lastActivityAt: null,
    previousRejection: null,
    previousOrganization: null,
    approvalReturn: null,
    approvalLimit: null,
    vat: null,
    buyingFor: null,
    buyingForReset: null,
  };
}

function emptyMiniCart(): CartMiniPayload {
  return {
    id: null,
    itemCount: 0,
    items: [],
    subtotal: { amount: 0, currency: 'PLN' },
  };
}

/**
 * Mini-cart payload (Feature 027 FR-007). Strips the heavy parts of the
 * full view: no re-pricing-on-read, no coupon re-evaluation, no per-line
 * `unavailable*`, no `droppedLines`, no `couponDroppedThisRead`, no
 * `primaryCta`. The header renders this on every page navigation so the
 * envelope is intentionally minimal.
 */
function serializeCartMini(cart: Cart, items: CartItem[]): CartMiniPayload {
  const currency = items[0]?.currency ?? 'PLN';
  const serializedItems = items.map((it) => {
    const unitPriceAmount = Number(it.unitPrice);
    return {
      id: it.id,
      productId: it.productId,
      variantId: it.variantId ?? null,
      quantity: it.quantity,
      unitPrice: { amount: unitPriceAmount, currency: it.currency },
      lineTotal: { amount: cartLineAmount(it.unitPrice, it.quantity), currency: it.currency },
    };
  });
  return {
    id: cart.id,
    itemCount: items.length,
    items: serializedItems,
    subtotal: { amount: Number(cartSubtotal(items)), currency },
  };
}

/**
 * Builds the cart-view response payload. Backward-compatible: the
 * foundation fields (`id`, `customerAccountId`, `organizationId`,
 * `anonymousCartToken`, `items` with `unitPrice`, `itemCount`, `subtotal`,
 * `createdAt`, `updatedAt`) are preserved verbatim so the existing
 * storefront keeps building.
 *
 * Feature 027 fields are additive: `salesChannelId`, `status`,
 * `approvalStatus`, `discount`, `grandTotal`, `primaryCta`,
 * `droppedLines`, `couponDroppedThisRead`, `lastActivityAt`, and per-line
 * `lineTotal`. The full view passes `recomputedPrices` — each line priced by
 * the chain placement charges by (`CartPricingRecompute`, issue #168) — and
 * `pricingRefusals`, the lines placement would refuse, which read as
 * unavailable at their stored price; the short answer (an added line) passes neither
 * and returns the stored `unitPrice`.
 */

function serializeCart(
  cart: Cart,
  items: CartItem[],
  recomputedPrices: Map<string, { amount: number; currency: string }> | null = null,
  couponDroppedThisRead: { code: string; reason: CouponDropReason } | null = null,
  productMeta: Map<string, ProductMeta> = new Map(),
  application: PromotionApplication | null = null,
  /** Feature 155 — the per-line minimum flags; absent on the answer of an added line. */
  minimumViews: Map<string, CartLineMinimumView> | null = null,
  /**
   * Issue #168 — lines the placement chain gives no orderable price: they read
   * as unavailable, because placement refuses them.
   */
  pricingRefusals: Map<string, RecomputeRefusal> | null = null,
  /**
   * Issue #436 — each line's VAT rate (a fraction) by cart item id; absent
   * when a rate could not be resolved and on the answer of an added line.
   */
  taxRates: Map<string, number> | null = null,
  /** `specs/182-related-payers/` FR-110 — the cart's *Buying for*, or `null`. */
  buyingFor: CartFullPayload['buyingFor'] = null,
  /** FR-116 — set on the one read that dropped the context. */
  buyingForReset: CartFullPayload['buyingForReset'] = null,
  /** Issue #3558 — the lines that name no variant, or one that is gone. */
  variantReasons: ReadonlyMap<string, LineVariantReason> = new Map(),
  variantNames: ReadonlyMap<string, { sku: string; label: string }> = new Map(),
  /** The lines an order would be refused for: sold out, or fewer left than they ask for. */
  shortages: ReadonlyMap<string, OrderableLineShortage> = new Map(),
): CartFullPayload {
  let currency = items[0]?.currency ?? 'PLN';
  // Each line at the price it is shown at, for the subtotal (issue #417: exact).
  const priced: Array<{ unitPrice: number | string; quantity: number }> = [];
  // Issue #436 — the VAT of the lines the subtotal sums, by the order's method.
  // With no rate resolved, only the net after the discount is read of it.
  const money = cartVatMoney(
    items.map((it) => {
      const recomputed = recomputedPrices?.get(it.id);
      return {
        unitPrice: recomputed ? recomputed.amount : it.unitPrice,
        quantity: it.quantity,
        taxRate: taxRates?.get(it.id) ?? 0,
      };
    }),
    application?.discountTotal ?? 0,
    application?.lineDiscounts,
  );
  const vat = taxRates && items.length > 0 ? money : null;
  const serializedItems = items.map((it, index) => {
    const recomputed = recomputedPrices?.get(it.id);
    const unitPriceAmount = recomputed ? recomputed.amount : Number(it.unitPrice);
    const lineCurrency = recomputed ? recomputed.currency : it.currency;
    if (currency === 'PLN' && lineCurrency !== 'PLN') currency = lineCurrency;
    priced.push({ unitPrice: recomputed ? recomputed.amount : it.unitPrice, quantity: it.quantity });
    const meta = productMeta.get(it.productId) ?? null;
    const minimum = minimumViews?.get(it.id) ?? null;
    const refusal = pricingRefusals?.get(it.id);
    const variantReason = variantReasons.get(it.id);
    const shortage = shortages.get(it.id);
    // Feature 043 — append the packaging-unit name to the display name when the
    // line was added as a packaging unit (e.g. "<name> (Paleta)").
    const packagingUnitName = it.packagingUnitName ?? null;
    const baseName = meta?.name ?? null;
    const displayName =
      baseName !== null && packagingUnitName
        ? `${baseName} (${packagingUnitName})`
        : baseName;
    return {
      id: it.id,
      productId: it.productId,
      variantId: it.variantId ?? null,
      quantity: it.quantity,
      unitPrice: { amount: unitPriceAmount, currency: lineCurrency },
      lineTotal: { amount: cartLineAmount(recomputed ? recomputed.amount : it.unitPrice, it.quantity), currency: lineCurrency },
      unavailable: (minimum?.unavailable ?? false) || refusal !== undefined || variantReason !== undefined || shortage !== undefined,
      // FR-037 — a line whose product record is gone, in the vocabulary the
      // storefront already renders. Issue #168 — a line placement would refuse
      // reads the same way: sold on request only is `not_purchasable`, no
      // price for this buyer is `no_price_in_customer_list`.
      unavailableReason:
        minimum?.unavailable || refusal === 'quote_only' || refusal === 'product_missing'
          ? ('not_purchasable' as const)
          : variantReason !== undefined
            ? it.quoteRequestId != null
              ? ('awaiting_seller' as const)
              : variantReason
            : refusal === 'unpriced'
              ? ('no_price_in_customer_list' as const)
              : shortage
                ? shortage.soldOut
                  ? ('out_of_stock' as const)
                  : ('insufficient_stock' as const)
                : null,
      ...(shortage && !shortage.soldOut && shortage.orderableQuantity !== null
        ? { orderableQuantity: shortage.orderableQuantity }
        : {}),
      ...(minimum
        ? { minOrderQuantity: minimum.minOrderQuantity, belowMinimum: minimum.belowMinimum }
        : {}),
      productName: baseName,
      productSlug: meta?.slug ?? null,
      productSku: meta?.sku ?? null,
      productThumbnailUrl: meta?.thumbnailUrl ?? null,
      variantSku: (it.variantId && variantNames.get(it.variantId)?.sku) || null,
      variantLabel: (it.variantId && variantNames.get(it.variantId)?.label) || null,
      packagingUnitName,
      packagingUnitBaseQuantity: it.packagingUnitBaseQuantity ?? null,
      displayName,
      ...(vat
        ? {
            taxRate: taxRates?.get(it.id) ?? 0,
            lineGross: { amount: vat.lines[index]!.gross, currency: lineCurrency },
          }
        : {}),
    };
  });
  const subtotal = cartSubtotal(priced);
  return {
    id: cart.id,
    customerAccountId: cart.customerAccountId ?? null,
    organizationId: cart.organizationId ?? null,
    salesChannelId: cart.salesChannelId ?? null,
    anonymousCartToken: cart.anonymousCartToken ?? null,
    status: cart.status,
    approvalStatus: cart.approvalStatus,
    items: serializedItems,
    itemCount: items.length,
    subtotal: { amount: Number(subtotal), currency },
    ...cartAmountsView({
      money,
      currency,
      code: cart.appliedPromotionCode ?? null,
      discountTotal: application?.discountTotal ?? 0,
      vatKnown: vat !== null,
    }),
    appliedPromotions: application
      ? application.appliedPromotions.map((ap) => ({
          promotionId: ap.promotionId,
          couponId: ap.couponId ?? null,
          ...(ap.code !== undefined ? { code: ap.code } : {}),
          amount: ap.amount,
          currency,
        }))
      : [],
    primaryCta: resolvePrimaryCta(cart),
    droppedLines: [],
    couponDroppedThisRead,
    createdAt: cart.createdAt.toISOString(),
    updatedAt: cart.updatedAt.toISOString(),
    lastActivityAt: cart.lastActivityAt.toISOString(),
    // Issue #650 — a read of other baskets, made by `answer()`.
    previousRejection: null,
    previousOrganization: null,
    approvalReturn: null,
    // Read with the approval policy, by `answer()`.
    approvalLimit: null,
    buyingFor,
    buyingForReset,
  };
}

function resolvePrimaryCta(cart: Cart) {
  // The `submit_for_approval` branch needs the buyer's approval policy, which
  // is a read; `answer()` in `registerCartRoutes` applies it to the one state
  // it can change (issue #619). Here it is the policy-free answer.
  return derivePrimaryCta({
    status: cart.status,
    approvalStatus: cart.approvalStatus,
    requiresApproval: false,
  });
}

/**
 * Issue #436 — each line's VAT rate as a fraction, by cart item id, by its
 * product's tax class, as placement resolves it; a line whose product record is
 * gone is priced as `simple`, as placement prices it. `null` when the
 * resolution failed: the caller answers no VAT rather than a rate it invented.
 */
async function lineTaxRates(
  deps: Pick<CartsDeps, 'cartTaxRates'>,
  request: FastifyRequest,
  cart: Cart,
  items: readonly CartItem[],
  records: readonly CatalogProductRecord[],
): Promise<Map<string, number> | null> {
  if (items.length === 0) return null;
  const typeOf = new Map(records.map((p) => [p.id, p.type]));
  const lineTypes = new Map(items.map((it) => [it.id, typeOf.get(it.productId) ?? ('simple' as const)]));
  const byType = await basketTaxRates(deps, request, cart, [...lineTypes.values()]);
  return byType === null ? null : new Map([...lineTypes].map(([itemId, type]) => [itemId, byType.get(type) ?? 0]));
}

/**
 * The price of each product as a catalogue card shows it to this basket's buyer
 * (issue #3195), on the payer's terms where the basket is bought on them. A
 * product with variants, which has no price of its own, answers its lowest one. A
 * product sold on request only, or that no price list prices, answers `null`. A
 * failed resolution answers no price at all: the strip stays, without prices.
 */
async function basketUnitPrices(
  deps: Pick<CartsDeps, 'emFactory' | 'cartLinePricing' | 'listingPrices'>,
  request: FastifyRequest,
  salesChannelId: string,
  cart: Cart,
  products: readonly CatalogProductRecord[],
): Promise<Map<string, UpsellPrice>> {
  try {
    const buyer = await deps.cartLinePricing.contextFor(deps.emFactory(), {
      organizationId: cart.organizationId ?? null,
      signedIn: Boolean(cart.organizationId),
      salesChannelId,
      customerAccountId: cart.customerAccountId ?? null,
      pricingOrganizationId: cart.buyingForTerms === 'payer' ? (cart.buyingForOrganizationId ?? null) : null,
    });
    if (!buyer.channel || products.length === 0) return new Map();
    const prices = await deps.listingPrices.resolveListingPrices({
      products,
      context: {
        salesChannel: buyer.channel,
        organization: buyer.organization,
        ...(buyer.organization && buyer.customerAccountId ? { customerAccountId: buyer.customerAccountId } : {}),
        ...(buyer.displayModeOrganizationId ? { displayModeOrganization: { id: buyer.displayModeOrganizationId } } : {}),
      },
    });
    return new Map(
      [...prices].map(([id, price]) => [
        id,
        {
          unitPrice: listingPriceMoney(price),
          ...(price.source === 'price_list' && price.variesByVariant ? { priceVariesByVariant: true } : {}),
        },
      ]),
    );
  } catch (err) {
    rethrowIfModuleDisabled(err);
    request.log.warn({ err, cartId: cart.id }, 'up-sell pricing failed; answering the strip without prices');
    return new Map();
  }
}

/**
 * The rate of each product type for this basket — its lines and, since issue
 * #3164, its up-sells. `null` when the resolution failed.
 */
async function basketTaxRates(
  deps: Pick<CartsDeps, 'cartTaxRates'>,
  request: FastifyRequest,
  cart: Cart,
  productTypes: readonly ProductType[],
): Promise<Map<ProductType, number> | null> {
  try {
    return await deps.cartTaxRates({
      // `specs/182-related-payers/` RP-14 — on the payer's terms the VAT is the payer's (its
      // status and country), the rate checkout charges (FR-064).
      organizationId:
        cart.buyingForTerms === 'payer' && cart.buyingForOrganizationId
          ? cart.buyingForOrganizationId
          : (cart.organizationId ?? null),
      productTypes,
    });
  } catch (err) {
    rethrowIfModuleDisabled(err);
    request.log.warn({ err, cartId: cart.id }, 'cart VAT resolution failed; answering no VAT');
    return null;
  }
}

/**
 * Bulk-fetches the product records for every productId on the cart — one read
 * the display names and the minimum flags share (feature 155, R11). Deliberately
 * the wide read: a soft-deleted product still names the line it is on.
 */
async function loadCartProducts(
  catalogProducts: CatalogProductReadPort,
  productIds: string[],
): Promise<CatalogProductRecord[]> {
  if (productIds.length === 0) return [];
  return catalogProducts.findByIds(Array.from(new Set(productIds)));
}

declare const crypto: { randomUUID: () => string };
