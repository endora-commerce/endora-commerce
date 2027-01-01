import {
  ERROR_CODES,
  isOrderMinimumEligibleType,
  type CartWritePort,
  type CatalogProductReadPort,
  type OrderCommandPort,
  type OrganizationPermissionPort,
  type OrganizationPermissionSubject,
  type PlaceOrderRequest,
  type PlacedOrderRecord,
  type QuickOrderOneClickEligibility,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { DefaultPreferenceService } from './default-preference-service.js';

export interface OneClickContext {
  customerAccountId: string;
  organizationId: string;
  /** The member's role id when the request's actor carries it (research R-15); the port reads the account's otherwise. */
  organizationRoleId?: string | null;
}

type OneClickPurchase = {
  productId: string;
  variantId?: string | null;
  quantity?: number;
};

export interface OneClickPlaceInput extends OneClickPurchase {
  /** A packaging unit of the product: `quantity` counts units then, and is 1 when absent. */
  packagingUnitId?: string;
  idempotencyKey?: string;
  /** The total the buyer was shown (issue #3892); an order that costs more is refused. */
  expectedTotal?: PlaceOrderRequest['expectedTotal'];
}

/**
 * OneClickService (feature 039, US5). Computes whether the one-click button
 * should show, and places a one-click order through the platform's one
 * placement path: write the chosen product into a working basket (the buyer's
 * active basket is left alone, issue #169), then run `OrderService.placeOrder`
 * from it with the buyer's resolved default methods
 * and addresses. All order validation (org active, minimum value, credit limit,
 * stock) and the payment-routing `nextAction` come from `placeOrder` (FR-029 /
 * FR-030); no parallel ordering path (FR-031).
 *
 * Both collaborators are `@endora-commerce/contracts` ports since feature 075's Phase C —
 * `cartWritePort` and `orderCommandPort`. The lazy `() => OrderService | null`
 * accessor is gone with them: the port's gate answers 503 `MODULE_DISABLED`
 * when `orders` is not present, which is the same refusal the `null` branch
 * spelled by hand, except that a `null` accessor was indistinguishable from a
 * wiring mistake. `placeOrder` answers `PlacedOrderRecord`, which is
 * `OrderRecord` **plus** `nextAction` — the payment routing this reply exists
 * to carry.
 *
 * **The channel is a per-call argument, not a constructor default** (issue #99,
 * D-48). It used to be `salesChannelId: string = 'default'` — a fifth
 * constructor parameter `backend.ts` never passed, so every deployment read the
 * setting against a channel *code*, tripped the settings seam guard, and
 * reported `setting_disabled` indistinguishably from an operator having
 * switched one-click buy off. The routes read the channel the canonical
 * resolver put on the request and hand it down; `null` means there is none, and
 * then the setting is read platform-wide (D-41 case c) and the order records no
 * channel rather than an invented one.
 */
/**
 * What the one-click buy uses of `orderCommandPort`: `place`
 * (`specs/186-aggregate-ports/` US11), which replaced the deprecated
 * `OrderPlacementPort.placeOrder` with the same arguments, and `previewTotal`.
 */
export type OrderPlacer = Pick<OrderCommandPort, 'place' | 'previewTotal'>;

export class OneClickService {
  constructor(
    private readonly preferenceService: DefaultPreferenceService,
    private readonly cartWrite: CartWritePort,
    private readonly orders: OrderPlacer,
    private readonly resolveOneClickEnabled: (salesChannelId: string | null) => Promise<boolean>,
    /**
     * Feature 155 (FR-010, R12.3) — where the default quantity comes from: the
     * product's pieces minimum. `quick_order` already declares `catalog`.
     */
    private readonly catalogProducts: CatalogProductReadPort,
    /**
     * `specs/170-organization-roles/` (OR-1, OR-6, FR-050; issue #653) — whom
     * one-click is for. `organizations`' port, resolved lazily by the
     * composition and never captured.
     */
    private readonly permissions: OrganizationPermissionPort,
  ) {}

  /**
   * Whether the PDP offers one-click buy to this member, and if not, why.
   *
   * The member's role is judged first (FR-050, research R-6, owner ruling
   * PR-8): no `quick_order.one_click` reads `permission_required`; holding it
   * without `carts.order_without_approval` reads `cart_approval_required` — a
   * cart of theirs needs approval, and one-click is a way round it (#653). In
   * that order, so a member lacking both reads `permission_required`, and both
   * before the operator setting and the defaults: a member who may not buy
   * this way is not told to set up defaults for it.
   *
   * With a quantity in `purchase` it also says what the order would cost now (issue #3892), computed
   * by the placement's code from a basket nobody stored. A refusal is the reason in `totalRefusal`,
   * never an error: whether the button is offered does not depend on it.
   */
  async eligibility(
    ctx: OneClickContext,
    salesChannelId: string | null,
    purchase?: OneClickPurchase & { packagingUnitId?: string },
    options: { language?: string; languageTag?: string } = {},
  ): Promise<QuickOrderOneClickEligibility> {
    const subject = subjectOf(ctx);
    if (!(await this.permissions.can(subject, 'quick_order.one_click'))) {
      return { enabled: false, reason: 'permission_required' };
    }
    if (!(await this.permissions.can(subject, 'carts.order_without_approval'))) {
      return { enabled: false, reason: 'cart_approval_required' };
    }
    const defaults = await this.#availableDefaults(ctx.customerAccountId, salesChannelId);
    if (typeof defaults === 'string') return { enabled: false, reason: defaults };
    const offered = { enabled: true, reason: null };
    if (purchase?.quantity === undefined || salesChannelId === null) return offered;

    const customer = { customerAccountId: ctx.customerAccountId, organizationId: ctx.organizationId };
    try {
      const basket = await this.cartWrite.previewItem(
        { ...customer, salesChannelId },
        {
          productId: purchase.productId,
          ...(purchase.variantId ? { variantId: purchase.variantId } : {}),
          quantity: purchase.quantity,
          ...(purchase.packagingUnitId ? { packagingUnitId: purchase.packagingUnitId } : {}),
        },
        options,
      );
      const preview = await this.orders.previewTotal(
        customer,
        basket,
        {
          deliveryMethodId: defaults.deliveryMethodId!,
          paymentMethodId: defaults.paymentMethodId!,
          billingAddressId: defaults.billingAddressId!,
          salesChannelId,
        },
        options,
      );
      return {
        ...offered,
        total: {
          goods: preview.subtotalGross,
          discount: preview.discountTotal,
          delivery: preview.deliveryTotal,
          paymentSurcharge: preview.paymentSurcharge,
          total: preview.total,
          currency: preview.currency,
        },
      };
    } catch (error) {
      rethrowIfModuleDisabled(error);
      if (!(error instanceof HttpError) || error.statusCode >= 500) throw error;
      return { ...offered, total: null, totalRefusal: error.code };
    }
  }

  /** The operator setting and the four defaults — what decided eligibility before roles. */
  async #availableDefaults(
    customerAccountId: string,
    salesChannelId: string | null,
  ) {
    const enabled = await this.resolveOneClickEnabled(salesChannelId);
    if (!enabled) return 'setting_disabled' as const;

    // For this channel: a default method the channel does not offer is not a
    // usable default, and the button must not be offered on the strength of it.
    const defaults = await this.preferenceService.resolveForCustomer(
      customerAccountId,
      salesChannelId,
    );
    if (
      !defaults.paymentMethodId ||
      !defaults.deliveryMethodId ||
      !defaults.billingAddressId ||
      !defaults.shippingAddressId
    ) {
      return 'missing_defaults' as const;
    }
    return defaults;
  }

  /**
   * `salesChannelId` is required here, unlike {@link eligibility}: the order is
   * placed from the basket of the channel it is placed on
   * (`specs/154-sales-channel-access/`), so the basket this fills and the order
   * it places have to name the same one.
   */
  async place(
    ctx: OneClickContext,
    input: OneClickPlaceInput,
    salesChannelId: string,
    /**
     * `language` — the language a minimum refusal names the product in
     * (feature 155, D3/D4). `languageTag` (issue #1308) — the request's scope
     * language, the channel language its `Accept-Language` asks for
     * (`requestScopeLanguage`): the line is added and the order placed judged
     * in it. Absent: the channel's default language.
     */
    options: { language?: string; languageTag?: string } = {},
  ): Promise<PlacedOrderRecord> {
    // The role first, on the same rule and in the same order as
    // `eligibility` (FR-050, PR-8): `403 ORGANIZATION_PERMISSION_REQUIRED`
    // naming the first missing code, before anything below reads or writes.
    // The route declares the same two guards; this is the line an in-process
    // caller cannot step round.
    const subject = subjectOf(ctx);
    const language = options.language ? { language: options.language } : {};
    await this.permissions.assert(subject, 'quick_order.one_click', language);
    await this.permissions.assert(subject, 'carts.order_without_approval', language);

    const defaults = await this.#availableDefaults(ctx.customerAccountId, salesChannelId);
    if (typeof defaults === 'string') {
      // Issue #641 (#86) — a code of its own, since `VALIDATION_FAILED` is never
      // translated. The reason is the `details.code` token, so each one reads as
      // its own sentence (`errors.ONE_CLICK_UNAVAILABLE.<reason>`), and stays as
      // `reason` for a client that branched on it.
      throw new HttpError(422, ERROR_CODES.ONE_CLICK_UNAVAILABLE, 'One-click buy is not available.', {
        code: defaults,
        reason: defaults,
      });
    }

    // Placement checks the saved method against the channel and working basket,
    // even when prices or the method change after the eligibility read.
    const customerCtx = { customerAccountId: ctx.customerAccountId, organizationId: ctx.organizationId };
    // Read before the basket is touched, so a failed read leaves it as it was.
    const quantity = input.quantity ?? (input.packagingUnitId ? 1 : await this.#defaultQuantity(input.productId));

    // The line is written into a working basket of the buyer's, and the order
    // is placed from it: the buyer's own active basket — a quote-seeded one
    // included — is not touched (issue #169). `addItems` creates the working
    // basket only once nothing is left to refuse the line for — resolution,
    // the minimums, the price — and placement removes it again when it refuses
    // (stock, the organization, a method), so a refused one-click leaves
    // nothing behind.
    //
    // The basket is one of the channel the order is placed on
    // (`specs/154-sales-channel-access/`, contracts/basket-attribution.md §1).
    const working = await this.cartWrite.addItems(
      { customer: { ...customerCtx, salesChannelId } },
      [
        {
          productId: input.productId,
          ...(input.variantId ? { variantId: input.variantId } : {}),
          quantity,
          ...(input.packagingUnitId ? { packagingUnitId: input.packagingUnitId } : {}),
        },
      ],
      {
        onLineError: 'throw',
        onBelowMinimum: 'throw',
        workingBasket: true,
        ...(options.language ? { language: options.language } : {}),
        ...(options.languageTag ? { languageTag: options.languageTag } : {}),
      },
    );

    return this.orders.place(
      customerCtx,
      {
        deliveryAddressId: defaults.shippingAddressId!,
        billingAddressId: defaults.billingAddressId!,
        deliveryMethodId: defaults.deliveryMethodId!,
        paymentMethodId: defaults.paymentMethodId!,
        salesChannelId,
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        ...(input.expectedTotal ? { expectedTotal: input.expectedTotal } : {}),
      },
      // Issue #1308 — placement re-judges the working basket's line, in the
      // language the add above judged it in.
      {
        ...(options.language ? { language: options.language } : {}),
        ...(options.languageTag ? { languageTag: options.languageTag } : {}),
        workingBasketId: working.cart.id,
      },
    );
  }

  /**
   * Feature 155 (FR-010, R12.3, analyze F14) — the product's pieces minimum
   * when its type carries one (`simple` / `configurable`) and it is above 1;
   * otherwise 1. A product the read does not find gets 1, and the add path
   * answers it with the unknown id's 404 — the minimum of a product the buyer
   * may not see only ever sizes a line `addItem` then refuses as unknown.
   */
  async #defaultQuantity(productId: string): Promise<number> {
    const product = await this.catalogProducts.findById(productId);
    if (!product || !isOrderMinimumEligibleType(product.type)) return 1;
    const minimum = product.minOrderQuantity;
    return minimum !== null && minimum > 1 ? minimum : 1;
  }
}

/** The member judged: the account, its Organization, and the role id when the actor carried one. */
function subjectOf(ctx: OneClickContext): OrganizationPermissionSubject {
  return {
    customerAccountId: ctx.customerAccountId,
    organizationId: ctx.organizationId,
    ...(ctx.organizationRoleId !== undefined ? { organizationRoleId: ctx.organizationRoleId } : {}),
  };
}
