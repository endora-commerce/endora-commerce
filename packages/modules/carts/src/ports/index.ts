/**
 * The port interfaces `carts` publishes whose signature carries a MikroORM
 * `EntityManager`, and **nothing that exists at runtime** (feature 080, T048;
 * D-169, D-171).
 *
 * `tsc` compiles this file to `export {};`. That is the property D-171 makes
 * the boundary decision on — *a subpath is contract surface iff the module it
 * resolves to exports no runtime binding* — and it is why this declaration has
 * its own file rather than sitting on top of `services/cart-read-port.ts`,
 * which exports the read service and the write-port factory beside it. A
 * consumer naming that file names the owner's implementation, whatever
 * `import type` erases; a consumer naming this one names a declaration and can
 * name nothing else.
 *
 * **This is not yet a supported specifier and the ledger still counts it.**
 * `carts` is not a workspace package, so there is no `exports` map for this to
 * be a subpath of, and `check:module-boundary` reads `orders`' relative import
 * exactly as it read the two entity imports it replaces — D-171 says so in as
 * many words: `resolveModulePackage` returns `null` for any specifier starting
 * with `.`, so an unconverted reach has no subpath for the exemption to apply
 * to, and reaching the exempt state takes three separable edits (package the
 * owner, publish the interface, rewrite the specifier). This file is the second
 * of those three, taken early because it is the one that does not need the
 * module to move.
 *
 * Everything else this module publishes is in `@endora-commerce/contracts` and
 * belongs there: `CartReadPort` and `CartWritePort` are contract DTOs end to
 * end, so by D-171's qualifying test — *"does this signature stop the interface
 * living in `packages/contracts`"* — neither belongs here. This one does, and
 * for one reason: its `EntityManager` parameter, which that package may not
 * name because `admin` and `storefront` both compile it (FR-034).
 *
 * No entity class leaves by this door, type-only included (D-168).
 */
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CartApprovalStatus, CartCustomerContext, CartRecord, CartWithItems, CouponDropReason } from '@endora-commerce/contracts';
export type CartLinePriceDrift = import('@endora-commerce/contracts').CartLinePriceDrift;

/**
 * Container name: `cartPlacementApplyPort`. Owner: `carts`.
 *
 * The basket half of order placement, run on the **caller's** `EntityManager`
 * (D-169). `orders` is the one consumer, and it has three questions: what is on
 * the basket I am turning into an order, is every line of it still priced at
 * what it may be ordered at, and — once that order exists — finish the basket
 * off against it.
 *
 * **The seam is not a defect in the design, it *is* the design.**
 * `carts_completed_order_fk` (`carts.completed_order_id` -> `orders.id`, `on
 * delete set null`, D-94.1) is what says so in the schema: the pointer cannot
 * be written before the order exists, and the order does not commit until
 * placement returns. A port that opened its own transaction would commit the
 * completion for a placement that then failed, which is precisely the property
 * `test/integration/orders/place-order-failure-preserves-cart.test.ts` asserts
 * the opposite of — a buyer whose placement fails finds their basket exactly as
 * they left it. The **cart-side** column is what forces that: an
 * `orders.cart_id` would have been satisfiable by completing the cart in a
 * second transaction, because the cart is already committed when the order row
 * is written. A foreign key needs the **table** and never the class (D-169), so
 * that constraint stands while this module publishes no entity class by name.
 *
 * **Why the read takes an `EntityManager` too**, when D-169 says a read handed
 * one is a write seam re-opened to serve a read. Because it is not a read this
 * module offers anybody — it is the first step of *this* protocol, and the rows
 * it returns are the rows {@link CartPlacementApplyPort.closeForOrder} then
 * writes. Reading them on a second `EntityManager` would put a commit boundary
 * between the totals a placement quotes and the basket it clears. The
 * standalone read is a different method on a different port and takes no
 * `EntityManager`: `CartReadPort.findActiveForCustomer` in
 * `@endora-commerce/contracts`, which is what `orders`' non-transactional
 * total preview resolves.
 *
 * **Owner off:** unreachable. `carts` declares `activation.nonDeactivatable`,
 * so it never enters an absent state, and there is no deactivation-consequence
 * to state for an owner the platform refuses to switch off. The port is
 * registered with `providePort` like every other name this module publishes, so
 * that the answer stays the manifest's to give and not this line's.
 */
export interface CartPlacementApplyPort {
  /**
   * Runs `place`, a whole placement with the transaction it opens, when its turn
   * comes. One process has a limited number of orders and of carts sent as quote
   * requests under way at a time, counted together; the others wait here, in the
   * order they came, without a database connection. One that waited 10 seconds is
   * refused, before it started, with `409 VERSION_CONFLICT`
   * (`details.code: 'checkout_busy'`). A placement made within another runs in
   * the other's turn.
   */
  inTurn<T>(place: () => Promise<T>): Promise<T>;
  /**
   * The customer's active basket and its lines, read on `em`.
   *
   * `em` is **required** (D-169). Its one caller is `placeOrder`, which always
   * passes the `EntityManager` its own transaction runs on; an optional
   * parameter is what lets the same method double as a standalone read, and
   * that is a lie about a seam whose whole content is that the read and the
   * write share a transaction.
   *
   * `null` when the customer has no active basket — the state the caller
   * answers `409 CART_EMPTY` for, together with an empty line list.
   */
  readActiveForPlacement(
    em: EntityManager,
    ctx: CartCustomerContext,
  ): Promise<CartWithItems | null>;
  /**
   * Issue #169 — the **working** basket `cartId` and its lines, read on `em`:
   * the basket an order is placed from on the customer's behalf (admin order
   * creation, one-click buy, the external order intake), written by
   * `CartWritePort.addItems` with `workingBasket` beside the customer's active
   * basket, which this never reads.
   *
   * `null` unless the cart is a working basket of `ctx.customerAccountId` on
   * `ctx.salesChannelId` — the caller answers that `409 CART_EMPTY`, as it does
   * a missing active basket. {@link closeForOrder} finishes it like any other.
   */
  readWorkingForPlacement(
    em: EntityManager,
    ctx: CartCustomerContext & { cartId: string },
  ): Promise<CartWithItems | null>;
  /**
   * Issue #169 — remove the working basket `cartId` of `customerAccountId`,
   * on this module's **own** `EntityManager`: for the caller whose placement
   * from it was refused, after that transaction rolled back, so a refused
   * placement leaves no basket behind. A no-op for any cart that is not that
   * customer's working basket — the customer's own baskets are out of its reach.
   */
  discardWorkingBasket(input: { cartId: string; customerAccountId: string }): Promise<void>;
  /**
   * Finish the basket the order was placed from: remove its lines, move it to
   * `completed`, stamp `completed_order_id` and release the anonymous-cart
   * token.
   *
   * `judged` is the basket as the read above answered it, the one the order was
   * allowed and priced on (issue #3526). The cart is locked and compared with it
   * first. When a judged line, the coupon, the payer, the approval, the quote
   * mark or the status is another by now, or the cart is gone, this throws
   * `409 VERSION_CONFLICT` (`details.code: 'cart_changed'`) and the caller lets
   * its transaction roll back. A cart another order was placed from is refused
   * the same way with `details.code: 'cart_ordered'`. A line added since is no part of the order: it
   * moves to the buyer's next active cart.
   *
   * The caller runs it once the order row exists and **before anything with an
   * effect outside the database**, a payment above all: from here on the cart is
   * locked until the transaction ends, so no second order can be placed from it.
   *
   * Runs on the same `em` as the read above and as the order's own writes, for
   * the reason `carts_completed_order_fk` gives.
   */
  closeForOrder(
    em: EntityManager,
    input: {
      judged: CartWithItems;
      orderId: string;
      /** The approval {@link judgeApproval} found the limit gives; written to the cart's history. */
      automaticApproval?: CartApprovalJudgement['automatic'];
    },
  ): Promise<void>;
  /**
   * {@link closeForOrder} without the comparison: it completes the cart with
   * whatever it holds by now, lines the order never had included, and is a no-op
   * for a cart that is not there. Placement no longer calls it.
   *
   * @deprecated since 0.118.0; use {@link CartPlacementApplyPort.closeForOrder} instead.
   */
  completeForOrder(
    em: EntityManager,
    input: { cartId: string; orderId: string },
  ): Promise<void>;
  /**
   * The basket's lines whose stored unit price is not the price they may be
   * ordered at now — empty when every line is current.
   *
   * A cart line is ordered at its stored price, so placement asks this before
   * it copies that price onto the order line, on the **same** `em` the read
   * above ran on so both answers describe one basket. "The price they may be
   * ordered at" is this module's answer, and the one it stores when a line is
   * added or its quantity changes: the agreed price at the agreed quantity of a
   * line seeded from an accepted Quote Request, otherwise the price list at the
   * line's current quantity for `organizationId`, otherwise the Product's own
   * price. A line with none of them, or one sold on request only, is reported
   * with `currentUnitPrice: null`.
   */
  findPriceDrift(
    em: EntityManager,
    input: { cartId: string; organizationId: string | null },
  ): Promise<CartLinePriceDrift[]>;
  /**
   * Store the price each line may be ordered at now, on this module's **own**
   * `EntityManager` — for the caller whose placement {@link findPriceDrift}
   * refused, after that transaction rolled back, so the basket the buyer goes
   * back to review holds the prices the next placement will accept. A line
   * with no orderable price keeps what it holds.
   */
  refreshLinePrices(input: { cartId: string; organizationId: string | null }): Promise<void>;
  /**
   * Issue #648 — whether the basket still awaits its Organization's approval,
   * so it may not be ordered yet: `organizationId` requires cart approval, the
   * basket's owner is not that Organization's administrator (the self-approval
   * exemption) and the basket is not approved as it stands. The rule
   * `POST /api/v1/cart/submit-for-approval` applies, read for placement, which
   * asks it about the basket {@link readActiveForPlacement} returned before
   * anything is reserved or written.
   *
   * "Approved as it stands": the basket is `approved` **and** its lines
   * (product, variant, quantity, unit price) and its payer are those the
   * approval covered, **and** its coupon still counts. An `approved` basket
   * whose contents moved, or whose coupon expired, is judged as one that was
   * never approved. That needs the basket's id, which
   * `readActiveForPlacement`'s record carries; an `approved` basket named
   * without one cannot be matched to its approval and is judged the same way.
   * Pass `em` — the transaction the basket was read on — so the comparison
   * reads the basket placement holds; without it the basket is read on this
   * module's own `EntityManager`.
   *
   * @deprecated since 0.118.0; use {@link CartPlacementApplyPort.judgeApproval} instead.
   */
  awaitsApproval(
    input: {
      cart: Pick<CartRecord, 'customerAccountId' | 'approvalStatus'> & Partial<Pick<CartRecord, 'id'>>;
      organizationId: string;
      /**
       * The basket owner's organization role, when the caller knows it — the
       * placer's own, off the request's actor, when they place their own basket
       * (`specs/170-organization-roles/` R-15, FR-080). The rule is then judged
       * from the role cache alone; absent, the owner's account is read for it.
       */
      organizationRoleId?: string | null;
    },
    em?: EntityManager,
  ): Promise<boolean>;
  /**
   * {@link awaitsApproval}, and why not: `automatic` is set when the basket's owner
   * needs approval and only the Organization's approval limit makes it unnecessary
   * (`specs/225-cart-approval-limit/`). The caller hands it to {@link closeForOrder}.
   * The basket is judged as it stands on `em`, the transaction it was read on.
   */
  judgeApproval(
    input: Parameters<CartPlacementApplyPort['awaitsApproval']>[0],
    em: EntityManager,
  ): Promise<CartApprovalJudgement>;
  /**
   * The basket's coupon when it no longer counts — it expired, its usage limit
   * is used up, its minimum spend is not reached, or the basket's sales channel
   * does not offer it — else `null`. A coupon that counts and gives nothing
   * because another promotion is better for the buyer answers `null`.
   *
   * Placement asks on the `em` it reads the basket with, so it never orders at
   * a total the buyer was not shown. It changes nothing.
   */
  unusableCoupon(em: EntityManager, input: { cartId: string }): Promise<CartUnusableCoupon | null>;
  /**
   * Take a coupon that no longer counts off the basket, on this module's **own**
   * `EntityManager`, and send a basket in approval back one step — for the
   * caller whose placement refused the basket for its coupon, after that
   * transaction rolled back. Answers the coupon and the approval state it left,
   * or `null` when the basket has no such coupon.
   */
  dropUnusableCoupon(input: {
    cartId: string;
  }): Promise<(CartUnusableCoupon & { approvalStatus: CartApprovalStatus }) | null>;
}

/** A coupon that no longer counts for the basket it is on, and why. */
export interface CartUnusableCoupon {
  readonly code: string;
  readonly reason: CouponDropReason;
}

/** {@link CartPlacementApplyPort.judgeApproval}'s answer. */
export interface CartApprovalJudgement {
  /** The basket may not be ordered yet. */
  readonly awaits: boolean;
  /** The limit and the net value of the goods it covered, two-place decimals of one currency. */
  readonly automatic: { readonly limit: string; readonly amount: string; readonly currency: string } | null;
}
