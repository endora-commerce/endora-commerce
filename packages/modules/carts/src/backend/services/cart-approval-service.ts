import { LockMode } from '@mikro-orm/core';
import type { EntityManager, FilterQuery } from '@mikro-orm/postgresql';
import { ERROR_CODES, isUuidShape } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import {
  makeCartApprovalDecisionCommand,
  makeCartApprovalSubmitCommand,
  submittedContents,
} from '../commands/cart-decision.commands.js';
import {
  CartChangedMeanwhile,
  StaleCartLinePlan,
  StaleCartValuation,
  cartIsInApproval,
  lockedOpenCart,
  makeCartContentsReArmCommand,
  type CartContentsWrite,
  type CartSystemChange,
} from '../commands/cart-line.commands.js';
import { makeCartCouponDropCommand } from '../commands/cart-coupon-drop.command.js';
import { lockCart } from '../commands/cart-row-lock.js';
import { Cart } from '../entities/cart.entity.js';
import { CartItem } from '../entities/cart-item.entity.js';
import type {
  CartApprovalLimit,
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CustomerAccountOrganizationChangedEvent,
  CustomerAccountReadPort,
  OrderQuoteSourcePort,
  OrganizationPermissionPort,
} from '@endora-commerce/contracts';
import type { CartAuditService } from './cart-audit-service.js';
import { assertCartMeetsMinimums, toCartMinimumItem } from './cart-minimums.js';
import { assertCartNamesVariants } from './cart-line-variants.js';
import { availableRecords, basketNamesAt, basketScopeLanguage, quoteLineRecords, withBasketOrderRules } from './cart-availability.js';
import { cartAudience } from './cart-service.js';
import { readOrganizationCarts } from './organization-cart-reach.js';
import { basketAwaitsApproval } from './cart-approval-policy.js';
import type { CartApprovalLimitService } from './cart-approval-limit-service.js';
import type { CartApprovalValuation } from './cart-approval-valuation.js';
import type { CartCouponCheck, DroppedCoupon } from './cart-coupon-check.js';

/** How often a cart that keeps changing is valued for one change by the system. */
const VALUATION_ATTEMPTS = 3;

/**
 * Approval-workflow state machine (feature 027 US4).
 *
 * Lives orthogonal to the main `status` enum: any cart may carry an
 * `approval_status` of `not_required` / `pending` / `approved` /
 * `rejected_by_org_admin`. Transitions:
 *
 *   not_required  → pending (buyer submits; their role lacks
 *                            `carts.order_without_approval`)
 *   pending       → approved (a holder of `carts.approve` approves)
 *   pending       → rejected_by_org_admin (a holder of `carts.approve`
 *                                          rejects; main status also flips
 *                                          to `rejected`)
 *   approved      → not_required (buyer changes the cart post-approval;
 *                                 must submit again, issue #3633)
 *   approved      → pending (the system takes off a coupon that no longer
 *                            counts or brings a price up to date; the approvers
 *                            are asked again at once) — or `not_required`, with
 *                            nobody asked, when the Organization's approval limit
 *                            covers the cart as it is now
 *   pending       → not_required (buyer mutates cart while it awaits
 *                                 approval; must submit again, issue #649)
 *   pending       → not_required (the owner's role gains
 *                                 `carts.order_without_approval`, or the
 *                                 owner moves to a role holding it — FR-034)
 *
 * `specs/170-organization-roles/` (OR-3) replaced the Organization's
 * `requires_cart_approval` switch and the administrator exemption with the
 * buyer's own `carts.order_without_approval` (`cart-approval-policy.ts`), and
 * "an administrator decides" with `carts.approve`. No approver decides on their
 * own pending cart (`CART_APPROVAL_SELF_APPROVE`).
 *
 * The `org_admin` actor type on the cart's own audit rows names the deciding
 * member's side of the transition, as it always has; it is a value of this
 * module's audit vocabulary, not a role check.
 *
 * Submitting, approving and rejecting run as Commands (issue #2474,
 * `commands/cart-decision.commands.ts`): the transition, the cart's history row
 * and the one audit-log entry the Command Bus writes commit together, and so
 * does the re-arm a content change causes ({@link writeContents}). The cascade
 * ({@link releasePendingApprovals}) is the system's own step and writes both
 * rows through `CartAuditService`.
 */

/** How many times a submission is judged when the cart keeps changing between its judgement and its write. */
const SUBMIT_ATTEMPTS = 3;

export interface ApproveActor {
  customerAccountId: string;
  organizationId: string;
  /**
   * The actor's role, when the request carries it (research R-15): the
   * approval rule then needs no read of the account (FR-080).
   */
  organizationRoleId?: string | null;
}

/**
 * Email-dispatch port (feature 027 T090). The carts module hands the
 * transition event + actor + cart payload to the composition root,
 * which is responsible for: (a) resolving recipients (org admins for
 * submit, the buyer for approve / reject), (b) rendering the i18n
 * template from the buyer / admin's preferred language, and (c)
 * calling the platform Mailer. Implementations are expected to be
 * fire-and-forget: a thrown error MUST NOT roll back the approval
 * transition (it would be a UX regression to fail an approve because
 * mail delivery hiccupped). Production composition wraps each method
 * in a try / catch + structured log.
 */
export interface CartEmailDispatch {
  onSubmittedForApproval(input: {
    cart: Cart;
    submitter: ApproveActor;
  }): Promise<void>;
  onApproved(input: {
    cart: Cart;
    approver: ApproveActor;
  }): Promise<void>;
  onRejected(input: {
    cart: Cart;
    rejector: ApproveActor;
    reason: string;
  }): Promise<void>;
}

export class CartApprovalService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly cartAuditService: CartAuditService,
    /**
     * `organizations`' permission port (`specs/170-organization-roles/`) — the
     * buyer's `carts.order_without_approval`, and which roles hold it when the
     * cascade (FR-034) asks. Reached lazily; never captured by the caller.
     */
    private readonly permissions: Pick<OrganizationPermissionPort, 'can' | 'rolesHolding'>,
    /** `customer_accounts`' read model — who holds a role, for the cascade. */
    private readonly customerAccounts: Pick<CustomerAccountReadPort, 'listByOrganization'>,
    /**
     * Feature 155 (owner ruling 2026-10-18) — the basket's products and units, so a
     * basket below a minimum is refused before it is sent for approval.
     */
    private readonly catalogProducts: Pick<CatalogProductReadPort, 'findByIds' | 'listPackagingUnitsByProductIds' | 'listVariantsByProductIds'>,
    /**
     * Feature 155 (FR-039) — `orders`' checkout-preview confirmation of the
     * basket's quote source, so a quote-seeded line is exempt at submit only
     * while its quote is still valid, as at placement.
     */
    private readonly quoteSource: OrderQuoteSourcePort,
    /**
     * Feature 163 (FR-006) — `catalog`'s availability answer: a basket holding
     * a product no longer available at its (channel, language) is refused at
     * submit as placement refuses it.
     */
    private readonly availability: Pick<
      CatalogProductAvailabilityPort,
      'filterAvailable' | 'effectiveOrderRules' | 'effectiveTexts'
    >,
    /** Runs the submission and the two decisions as Commands (issue #2474). */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    /** Told of a cart the cascade could not withdraw, and of one the approval limit could not value. */
    private readonly log: (message: string, context: Record<string, unknown>) => void,
    private readonly emailDispatch?: CartEmailDispatch,
    /** Whether a cart's coupon still counts when it is decided on ({@link approve}). */
    private readonly couponCheck?: Pick<CartCouponCheck, 'dropped'>,
    /** The Organization's approval limit (`specs/225-cart-approval-limit/`); absent, there is none. */
    private readonly approvalLimit?: Pick<CartApprovalLimitService, 'approvalWithin' | 'valuationOf' | 'view'>,
  ) {}

  /**
   * Fire-and-forget e-mail dispatch. Wraps each call so any throw is
   * swallowed — approval transitions must complete even if mail
   * delivery hiccups. Production composition is responsible for
   * surfacing the failure through the platform's log + alerting paths.
   */
  private async dispatch<T>(fn: () => Promise<T>): Promise<void> {
    if (!this.emailDispatch) return;
    try {
      await fn();
    } catch {
      // Swallow — see contract on CartEmailDispatch.
    }
  }

  /**
   * Whether `buyer`'s basket `cartId`, which is in no approval, must be sent for
   * approval before it is ordered (issue #619): their role lacks
   * `carts.order_without_approval` and the Organization's limit does not cover the
   * basket — the condition {@link submitForApproval} refuses on, read for the
   * cart's primary call to action. `limit` is the limit of a buyer whose role needs
   * approval, for the cart page to name; `null` for anybody else.
   *
   * A cart that cannot be valued (its VAT or promotions do not answer) is shown as
   * one to send, so that it can be read; nothing is stored. Sending it is refused
   * with the failure ({@link submitForApproval}), and so is placing it.
   */
  submissionRequired(
    cartId: string,
    buyer: ApproveActor,
  ): Promise<{ required: boolean; limit: CartApprovalLimit | null }> {
    return this.#submissionRequired(cartId, buyer, (err) =>
      this.log('cart not valued for the approval limit; it is shown as one to send for approval', { err, cartId }),
    );
  }

  /** `notValued` is told of a cart whose value could not be worked out; unless it throws, the limit does not cover the cart. */
  async #submissionRequired(
    cartId: string,
    buyer: ApproveActor,
    notValued: (err: unknown) => void,
  ): Promise<{ required: boolean; limit: CartApprovalLimit | null }> {
    let limit: CartApprovalLimit | null = null;
    const required = await basketAwaitsApproval(
      { permissions: this.permissions },
      {
        cart: { customerAccountId: buyer.customerAccountId, approvalStatus: 'not_required' },
        organizationId: buyer.organizationId,
        organizationRoleId: buyer.organizationRoleId ?? null,
        approvedContentsCurrent: false,
        withinLimit: async () => {
          const limits = this.approvalLimit;
          if (!limits) return false;
          ({ limit } = await limits.view(buyer.organizationId));
          if (!limit) return false;
          const em = this.emFactory();
          const cart = await em.findOne(Cart, { id: cartId });
          try {
            return cart !== null && (await limits.approvalWithin(em, cart)) !== null;
          } catch (err) {
            rethrowIfModuleDisabled(err);
            notValued(err);
            return false;
          }
        },
      },
    );
    return { required, limit };
  }

  /**
   * Runs `change`, a Command by the system, with the cart valued against the
   * Organization's approval limit before the Command opens its transaction. A cart that
   * changed in between is valued again; one that keeps changing is left as it is
   * ({@link CartChangedMeanwhile}), and so is one that cannot be valued: the failure is
   * thrown, the cart keeps its approval and no approver is asked.
   */
  async #valuedFirst<T>(
    cartId: string,
    effect: { readonly dropsCoupon: boolean },
    change: (valuation: CartApprovalValuation | undefined) => Promise<T>,
  ): Promise<T> {
    if (!this.approvalLimit) return change(undefined);
    for (let attempt = 0; attempt < VALUATION_ATTEMPTS; attempt += 1) {
      const valuation = await this.approvalLimit.valuationOf(cartId, effect);
      try {
        return await change(valuation);
      } catch (err) {
        if (!(err instanceof StaleCartValuation)) throw err;
      }
    }
    throw new CartChangedMeanwhile();
  }

  /**
   * Buyer submits the cart for approval. Refuses if:
   *   - the cart is empty
   *   - approval_status is already non-`not_required`
   *   - the buyer's role holds `carts.order_without_approval`, so approval is
   *     not required (`CART_APPROVAL_NOT_REQUIRED` — an administrator
   *     included, who was refused `CART_APPROVAL_SELF_SUBMIT` before
   *     `specs/170-organization-roles/`) — or the Organization's approval limit
   *     covers the cart
   *   - a line is below a minimum or its product is gone (feature 155, owner
   *     ruling 2026-10-18, FR-039) — the refusal placement would give, with the
   *     quote-line exemption honoured only once `orders` confirms the quote
   *     source, so a basket that cannot be ordered is never sent for approval
   *
   * Those checks ask other modules and run before the Command opens. The Command
   * submits the locked cart only while it holds what was judged; a cart that
   * changed in between is judged again, at most {@link SUBMIT_ATTEMPTS} times,
   * and then refused with `409 VERSION_CONFLICT`.
   */
  async submitForApproval(
    basket: Cart,
    actor: ApproveActor,
    options: { language?: string | undefined } = {},
  ): Promise<Cart> {
    for (let attempt = 0; attempt < SUBMIT_ATTEMPTS; attempt += 1) {
      const judged = await this.#judgeSubmission(basket, actor, options);
      let submitted: Cart;
      try {
        // Issue #2474 — the transition, its history row and its one audit-log
        // entry commit together on the Command's transaction.
        submitted = await this.commandBus.run(
          makeCartApprovalSubmitCommand({ cartId: basket.id, submitterId: actor.customerAccountId, judged }),
        );
      } catch (err) {
        if (err instanceof StaleCartLinePlan) continue;
        throw err;
      }
      await this.dispatch(() => this.emailDispatch!.onSubmittedForApproval({ cart: submitted, submitter: actor }));
      return submitted;
    }
    throw new CartChangedMeanwhile();
  }

  /** Every refusal of {@link submitForApproval}; answers what it judged ({@link submittedContents}). */
  async #judgeSubmission(
    basket: Cart,
    actor: ApproveActor,
    options: { language?: string | undefined },
  ): Promise<string> {
    const em = this.emFactory();
    if (!basket.organizationId || basket.organizationId !== actor.organizationId) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'cart_not_found');
    }
    // Issue #619 — `basket` was loaded by the caller's entity manager, and
    // `emFactory` forks per call, so flushing this one wrote nothing for it:
    // the route answered `pending` while the row stayed `not_required`. Every
    // check below is made on this manager's own copy, and the write on the
    // Command's (issue #2474), which answers the cart it wrote.
    const cart = await em.findOne(Cart, { id: basket.id });
    if (!cart) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'cart_not_found');
    }

    const items = await em.find(CartItem, { cartId: cart.id });
    if (items.length === 0) {
      throw new HttpError(422, ERROR_CODES.CART_EMPTY, 'cart_empty');
    }
    // Issue #86 — each refusal below has a code of its own: raised as
    // `VALIDATION_FAILED` its token was the message, which the envelope never
    // replaces, so the buyer read `approval_already_initiated` in every
    // language and a client could not tell it from a malformed request.
    if (cart.approvalStatus !== 'not_required') {
      throw new HttpError(
        422,
        ERROR_CODES.CART_APPROVAL_ALREADY_SUBMITTED,
        'This cart has already been sent for approval.',
        { cartId: cart.id, approvalStatus: cart.approvalStatus },
      );
    }

    // A cart whose value is not known is not sent: its approvers would be asked for one the limit may cover.
    const { required } = await this.#submissionRequired(cart.id, actor, (err) => {
      throw err;
    });
    if (!required) {
      throw new HttpError(
        422,
        ERROR_CODES.CART_APPROVAL_NOT_REQUIRED,
        'This cart can be ordered without approval; it is not sent for approval.',
      );
    }

    // Issue #3558 — a line without its variant cannot be ordered, so it cannot be sent for approval.
    await assertCartNamesVariants(
      this.catalogProducts,
      items,
      await this.catalogProducts.findByIds([...new Set(items.map((item) => item.productId))]),
    );
    await assertCartMeetsMinimums(this.catalogProducts, {
      cart: { sourceQuoteRequestId: cart.sourceQuoteRequestId ?? null },
      items: items.map(toCartMinimumItem),
      language: options.language,
      // Feature 163 — available at the basket's (channel, L), judged on that
      // channel's minimums (FR-006, FR-100).
      availableOnly: async (products) => {
        const scope = {
          channelId: cart.salesChannelId,
          languageCode: cart.salesChannelId ? basketScopeLanguage(cart.salesChannelId, options.language) : null,
          audience: cartAudience({
            customer: { ...actor, salesChannelId: cart.salesChannelId ?? '' },
          }),
        };
        const available = await availableRecords(this.availability, products, scope);
        // Spec 202 FR-090 — a line an accepted quote keeps is judged as the cart view judges it.
        const quoteLines = await quoteLineRecords(
          this.availability,
          products,
          available,
          items,
          cart.sourceQuoteRequestId,
          scope,
        );
        return withBasketOrderRules(this.availability, [...available, ...quoteLines], cart.salesChannelId);
      },
      // Feature 174 (FR-030) — a refusal names the product as the basket shows it.
      namesAt: (productIds) =>
        basketNamesAt(
          this.availability,
          productIds,
          cart.salesChannelId,
          cart.salesChannelId ? basketScopeLanguage(cart.salesChannelId, options.language) : null,
        ),
      confirmQuoteSource: (quoteRequestId) =>
        this.quoteSource.quoteSourceHonoursExemptions({
          organizationId: actor.organizationId,
          quoteRequestId,
          basketLines: items.map((item) => ({
            productId: item.productId,
            variantId: item.variantId ?? null,
            unitPrice: item.unitPrice,
          })),
        }),
    });
    return submittedContents(cart, items);
  }

  /**
   * A holder of `carts.approve` approves a pending cart — the route has judged
   * the permission. The cart's state is checked before its owner (owner ruling
   * PR-9, R-36): a cart that is not pending is `CART_APPROVAL_NOT_PENDING`
   * whoever owns it, and only one's own **pending** cart is
   * `CART_APPROVAL_SELF_APPROVE`.
   *
   * The approval covers the basket as the approver finds it: its lines and its
   * payer are fingerprinted beside the `approved` state, and placement orders
   * the basket as approved only while it still answers that fingerprint. A
   * coupon that no longer counts comes off with the decision, so that dropping
   * it later does not bring the same cart back to the approver.
   */
  async approve(cartId: string, actor: ApproveActor): Promise<Cart> {
    const droppedCoupon = await this.#droppedCouponOf(cartId, actor);
    const cart = await this.commandBus.run(
      makeCartApprovalDecisionCommand({
        cartId,
        approver: actor,
        decision: { kind: 'approve', ...(droppedCoupon ? { droppedCoupon } : {}) },
        load: (em) => this.#organizationCart(em, cartId, actor),
      }),
    );
    await this.dispatch(() =>
      this.emailDispatch!.onApproved({ cart, approver: actor }),
    );
    return cart;
  }

  /**
   * Takes a coupon that no longer counts off an account's cart and sends a cart
   * in approval back one step ({@link makeCartCouponDropCommand}). The approvers
   * are asked again as on a submission: a cart that is `pending` now was
   * `approved` before. Answers the cart as written, `null` when there was
   * nothing to take off.
   */
  async dropCoupon(
    input: Omit<Parameters<typeof makeCartCouponDropCommand>[0], 'valuation'>,
  ): Promise<Cart | null> {
    const cart = await this.#valuedFirst(input.cartId, { dropsCoupon: true }, (valuation) =>
      this.commandBus.run(makeCartCouponDropCommand({ ...input, valuation })),
    );
    if (cart) await this.#askAgain(cart, input.customerAccountId);
    return cart;
  }

  /**
   * {@link writeContents} for a change the system makes: an `approved` cart goes
   * back to its approvers (`pending`), who are asked again as on a submission. A
   * `write` that answers `false` changed nothing, so nobody is asked. `write` may
   * run again, on the cart read again, when the cart changed after it was valued
   * ({@link #valuedFirst}); it changes stored prices only.
   */
  async writeSystemChange(
    em: EntityManager,
    cart: Cart,
    customerAccountId: string | null | undefined,
    system: CartSystemChange,
    write: CartContentsWrite,
  ): Promise<Cart> {
    let changed = false;
    const written = await this.#write(
      em,
      cart,
      customerAccountId,
      async (target, row) => {
        const answer = await write(target, row);
        changed = answer !== false;
        return answer;
      },
      system,
    );
    if (changed && customerAccountId) await this.#askAgain(written, customerAccountId);
    return written;
  }

  /** The approval request for a cart the system changed: one that is `pending` now was `approved` before. */
  async #askAgain(cart: Cart, customerAccountId: string): Promise<void> {
    if (cart.approvalStatus !== 'pending' || !cart.organizationId) return;
    const submitter = { customerAccountId, organizationId: cart.organizationId };
    await this.dispatch(() => this.emailDispatch!.onSubmittedForApproval({ cart, submitter }));
  }

  async #droppedCouponOf(cartId: string, actor: ApproveActor): Promise<DroppedCoupon | null> {
    if (!this.couponCheck || !isUuidShape(cartId)) return null;
    const em = this.emFactory();
    const cart = await readOrganizationCarts(actor.organizationId, () =>
      em.findOne(Cart, { id: cartId, organizationId: actor.organizationId, approvalStatus: 'pending' }),
    );
    if (!cart?.appliedPromotionCode) return null;
    return this.couponCheck.dropped(cart, await em.find(CartItem, { cartId: cart.id }));
  }

  /** A holder of `carts.approve` rejects a pending cart with a reason; checked as {@link approve}. */
  async reject(cartId: string, actor: ApproveActor, reason: string): Promise<Cart> {
    const cart = await this.commandBus.run(
      makeCartApprovalDecisionCommand({
        cartId,
        approver: actor,
        decision: { kind: 'reject', reason },
        load: (em) => this.#organizationCart(em, cartId, actor),
      }),
    );
    await this.dispatch(() =>
      this.emailDispatch!.onRejected({ cart, rejector: actor, reason }),
    );
    return cart;
  }

  /**
   * A cart of the approver's own Organization, loaded into `em` and locked there (issue #619). A
   * member's cart is outside the approver's customer filter, so it is read
   * through {@link readOrganizationCarts}; a cart of another Organization, a
   * working basket and an unknown id are all the same 404.
   */
  async #organizationCart(em: EntityManager, cartId: string, actor: ApproveActor): Promise<Cart> {
    if (!isUuidShape(cartId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'cart_not_found');
    const cart = await readOrganizationCarts(actor.organizationId, () =>
      lockCart(em, { id: cartId, organizationId: actor.organizationId, status: { $ne: 'working' } }),
    );
    if (!cart) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'cart_not_found');
    }
    return cart;
  }

  /**
   * FR-034 — `roleId` of `organizationId` gained `carts.order_without_approval`
   * (`organization_role.permissions_changed.v1`): every `pending` cart of an
   * account holding the role returns to `not_required`.
   */
  async onRoleGainedOrderWithoutApproval(organizationId: string, roleId: string): Promise<void> {
    const members = await this.customerAccounts.listByOrganization(organizationId, { activeOnly: true });
    await this.releasePendingApprovals(
      organizationId,
      members.filter((member) => member.organizationRoleId === roleId).map((member) => member.id),
      { reason: 'organization_role_permissions_changed', roleId },
    );
  }

  /**
   * FR-034 — `customerAccountId` moved from `fromRoleId` to `toRoleId`
   * (`customer_account.organization_role_changed.v1`): when the new role holds
   * `carts.order_without_approval` and the old one did not, the account's
   * `pending` carts return to `not_required`. A role that no longer exists — a
   * deleted role's holders are moved as its children — reads as not holding it.
   */
  async onMemberRoleChanged(input: {
    organizationId: string;
    customerAccountId: string;
    fromRoleId: string;
    toRoleId: string;
  }): Promise<void> {
    if (input.fromRoleId === input.toRoleId) return;
    const holding = await this.permissions.rolesHolding(input.organizationId, 'carts.order_without_approval');
    if (!holding.includes(input.toRoleId) || holding.includes(input.fromRoleId)) return;
    await this.releasePendingApprovals(input.organizationId, [input.customerAccountId], {
      reason: 'organization_role_changed',
      roleId: input.toRoleId,
    });
  }

  /**
   * Issue #3375 — the account left `fromOrganizationId`
   * (`customer_account.organization_changed.v1`): what it sent for approval
   * there is withdrawn, so that Organization's approver is not asked to decide
   * on a basket nobody will order from. The basket itself is closed on the
   * buyer's next read (`CartService`). An Organization merge moves its members'
   * baskets with them, approval included, so it withdraws nothing.
   */
  async onMemberLeftOrganization(event: CustomerAccountOrganizationChangedEvent): Promise<void> {
    if (event.mode === 'merge') return;
    await this.releasePendingApprovals(event.fromOrganizationId, [event.customerAccountId], {
      reason: 'organization_changed',
    });
  }

  /**
   * The cascade's one write: every `pending` cart of `customerAccountIds` in
   * `organizationId` returns to `not_required`, audited in this module's own
   * per-cart trail as `approval_policy_reset` — the transition switching the
   * old policy off made (`carts.md` § *Lifecycle*) — by the system, with what
   * caused it in the metadata. An `approved` cart stays approved (FR-034).
   *
   * Each cart is withdrawn in a transaction of its own, on its locked row, and
   * only while it is still `pending` there. The event bus does not call a failed
   * subscriber again, so a cart that fails is logged and the others go on. The
   * cart left out stays in the approver's queue until it is decided there, its
   * buyer changes it (which withdraws the submission) or orders from it
   * (placement asks for the permission, not for this state).
   *
   * The read crosses the customer filter through {@link readOrganizationCarts}
   * and names the Organization in its own `where`; it is reached from a
   * subscriber, so the ambient scope is the system's.
   */
  private async releasePendingApprovals(
    organizationId: string,
    customerAccountIds: readonly string[],
    cause: { reason: string; roleId?: string },
  ): Promise<void> {
    if (customerAccountIds.length === 0) return;
    const pending = {
      organizationId,
      customerAccountId: { $in: [...customerAccountIds] },
      approvalStatus: 'pending' as const,
    };
    const affected = await readOrganizationCarts(organizationId, () =>
      this.emFactory().find(Cart, pending, { fields: ['id'] }),
    );
    for (const { id } of affected) {
      try {
        await this.emFactory().transactional((tx) => this.#releasePendingApproval(tx, id, pending, cause));
      } catch (err) {
        this.log('[carts] a submission for approval could not be withdrawn; the cart stays in the approver\'s queue', {
          err,
          cartId: id,
          ...cause,
        });
      }
    }
  }

  /** One cart of {@link releasePendingApprovals}, on `tx`; writes nothing when it is `pending` no longer. */
  async #releasePendingApproval(
    tx: EntityManager,
    id: string,
    pending: FilterQuery<Cart> & { organizationId: string },
    cause: { reason: string; roleId?: string },
  ): Promise<void> {
    const cart = await readOrganizationCarts(pending.organizationId, () =>
      tx.findOne(Cart, { $and: [pending, { id }] }, { lockMode: LockMode.PESSIMISTIC_WRITE }),
    );
    if (!cart) return;
    cart.approvalStatus = 'not_required';
    cart.submittedForApprovalAt = null;
    // command-coverage-ignore: system-initiated by the approval cascade — reached only from the `organization_role.permissions_changed.v1` and `customer_account.organization_role_changed.v1` subscribers after the role change committed, with no operator and no Command in scope; each row records one cart returned `pending` → `not_required` by the system (`actorType: 'system'`).
    this.cartAuditService.recordWithin(tx, [
      {
        cartId: cart.id,
        actorType: 'system',
        action: 'approval_policy_reset',
        fromState: 'pending',
        toState: 'not_required',
        metadata: { ...cause },
      },
    ]);
  }

  /**
   * Writes a buyer's change of what a cart holds that has no Command of its own
   * — a coupon applied or removed, the payer chosen or reset, the lines replaced by a
   * reorder or an accepted quote — and takes a cart in approval out of it. What
   * the system changes goes through {@link writeSystemChange}.
   *
   *   approved → not_required  issue #3633: the approval no longer covers the
   *                            cart, and the buyer sends it when it is ready
   *   pending  → not_required  issue #649 (owner ruling 2026-11-03, option b):
   *                            the administrator would otherwise approve
   *                            contents other than those submitted, so the
   *                            submission is withdrawn and the buyer submits
   *                            again. `not_required` is the pre-submission
   *                            state because it is the only one
   *                            {@link submitForApproval} starts from.
   *
   * A cart in approval is written by the Command
   * `cart.approval_resubmission_required` (issue #2474): `write` runs on the
   * Command's transaction, on the cart it locked, so the change and the
   * transition commit together or not at all.
   *
   * Which of the two it is, is decided on the cart as it is under a lock, never
   * on the copy the caller read: an approval may land in between. A basket with
   * an owner is therefore read again and locked even where it is in no approval,
   * which costs one read by id and runs no Command. A guest's basket has no
   * approval ({@link submitForApproval} takes an account), so it alone is
   * written on `em` in one flush, unlocked; whether an account's role needs
   * approval is no such test, because it takes a read of its own and the role
   * may change. `write` touches only the manager and the cart it is handed.
   *
   * A cart completed or rejected in between is refused ({@link CartNoLongerOpen})
   * with nothing written. Answers the cart as written. CartService's line writes do not come here:
   * each is a Command and runs the same transition as its child.
   */
  async writeContents(
    em: EntityManager,
    cart: Cart,
    customerAccountId: string | null | undefined,
    write: CartContentsWrite,
  ): Promise<Cart> {
    return this.#write(em, cart, customerAccountId, write);
  }

  async #write(
    em: EntityManager,
    cart: Cart,
    customerAccountId: string | null | undefined,
    write: CartContentsWrite,
    system?: CartSystemChange,
  ): Promise<Cart> {
    if (!customerAccountId) {
      await write(em, cart);
      await em.flush();
      return cart;
    }
    const written = cartIsInApproval(cart) ? null : await this.#writeOutsideApproval(cart.id, write);
    if (written) return written;
    const input = { cartId: cart.id, customerAccountId, write };
    return system
      ? this.#valuedFirst(cart.id, { dropsCoupon: false }, (valuation) =>
          this.commandBus.run(makeCartContentsReArmCommand({ ...input, system, valuation })),
        )
      : this.commandBus.run(makeCartContentsReArmCommand(input));
  }

  /** {@link writeContents} for a cart in no approval; `null`, with nothing written, when the locked cart is in one. */
  async #writeOutsideApproval(cartId: string, write: CartContentsWrite): Promise<Cart | null> {
    return this.emFactory().transactional(async (tx) => {
      const cart = await lockedOpenCart(tx, cartId);
      if (cartIsInApproval(cart)) return null;
      await write(tx, cart);
      await tx.flush();
      return cart;
    });
  }
}
