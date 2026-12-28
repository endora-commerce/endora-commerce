import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, unitPriceHalfUp } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { lockCart } from './cart-row-lock.js';
import type { Cart } from '../entities/cart.entity.js';
import { CartItem } from '../entities/cart-item.entity.js';
import type { DroppedCoupon } from '../services/cart-coupon-check.js';
import { approvedContentsFingerprint } from '../services/cart-approval-contents.js';
import { stageCartHistory } from '../services/cart-audit-service.js';
import { CartNoLongerOpen, StaleCartLinePlan, cartIsClosed } from './cart-line.commands.js';

/**
 * The decisions taken on a cart as a whole, as Commands (issue #2474): a buyer
 * sending it for approval, an approver approving or rejecting it, and a platform
 * administrator rejecting it.
 *
 * Each Command reads the cart on its own transaction and locks it, so a change of
 * what the cart holds ({@link CartContentsWrite}, a line's Command) either
 * committed before the decision, which then sees it, or waits for it. It refuses
 * as the service always has, and a cart that is closed; it writes the transition
 * and stages the cart's history row
 * (`cart_audit_entries`, through {@link stageCartHistory}) on that transaction.
 * The Command Bus writes the one audit-log entry there: `cart.<action>` about the
 * cart, its actor and network details from the request, and the state codes
 * (`{ state }` before and after) the hand-written entry carried — never the
 * reason, a line or the cart's customer account or Organization
 * (`specs/conventions/audit-state.md`, `CARTS_AUDIT_KEYS`). The history row
 * keeps the reason, as before. A refusal rolls the transaction back: nothing is
 * written and nothing is recorded.
 *
 * Reads of other modules (the minimums at submission) and the approval e-mails
 * stay with the caller, outside the transaction.
 */

/** Who decides on a cart from the storefront: a member of the cart's Organization. */
export interface CartDeciderInput {
  readonly customerAccountId: string;
  readonly organizationId: string;
}

/**
 * What a submission is judged on — every column of the lines and the cart that
 * the "not empty" and minimum checks read — as one comparable value.
 */
export function submittedContents(
  cart: Pick<Cart, 'salesChannelId' | 'sourceQuoteRequestId'>,
  items: readonly CartItem[],
): string {
  return JSON.stringify([
    cart.salesChannelId ?? null,
    cart.sourceQuoteRequestId ?? null,
    items
      .map((item) => [
        item.id,
        item.productId,
        item.variantId ?? null,
        item.quantity,
        item.packagingUnitId ?? null,
        item.packagingUnitBaseQuantity ?? null,
        item.agreedQuantity ?? null,
        unitPriceHalfUp(item.unitPrice),
        item.currency,
      ])
      .sort(([a], [b]) => (a! < b! ? -1 : 1)),
  ]);
}

/**
 * `cart.approval_submitted` — a buyer sends their cart for approval. `judged` is
 * what the caller's checks were made on ({@link submittedContents}); a locked
 * cart that holds anything else throws {@link StaleCartLinePlan} and is judged
 * again.
 */
export function makeCartApprovalSubmitCommand(input: {
  readonly cartId: string;
  readonly submitterId: string;
  readonly judged: string;
}): Command<Cart> {
  return {
    action: 'cart.approval_submitted',
    objectType: 'cart',
    objectId: input.cartId,
    run: async ({ em }) => {
      const cart = await lockCart(em, { id: input.cartId });
      if (!cart) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'cart_not_found');
      // Issue #86 — its own code. Asked again here: a second submission that
      // passed the caller's check meanwhile is refused on the transaction.
      if (cart.approvalStatus !== 'not_required') {
        throw new HttpError(
          422,
          ERROR_CODES.CART_APPROVAL_ALREADY_SUBMITTED,
          'This cart has already been sent for approval.',
          { cartId: cart.id, approvalStatus: cart.approvalStatus },
        );
      }
      if (cartIsClosed(cart)) throw new CartNoLongerOpen();
      if (submittedContents(cart, await em.find(CartItem, { cartId: cart.id })) !== input.judged) {
        throw new StaleCartLinePlan();
      }
      cart.approvalStatus = 'pending';
      cart.submittedForApprovalAt = new Date();
      cart.lastActivityAt = new Date();
      stageCartHistory(em, {
        cartId: cart.id,
        actorType: 'customer',
        actorId: input.submitterId,
        action: 'approval_submitted',
        fromState: 'not_required',
        toState: 'pending',
      });
      await em.flush();
      return { result: cart, before: { state: 'not_required' }, after: { state: 'pending' } };
    },
  };
}

/**
 * `cart.approval_approved` / `cart.approval_rejected` — a holder of
 * `carts.approve` decides on a pending cart of their Organization. The route has
 * judged the permission; `load` is the caller's reach read (a member's cart is
 * outside the approver's customer filter), made on the Command's transaction
 * under a lock.
 * The cart's state is checked before its owner (owner ruling PR-9, R-36).
 *
 * Approving fingerprints the basket as the approver finds it; rejecting closes
 * it (`status = 'rejected'`) with the reason on the cart and its history row.
 */
export function makeCartApprovalDecisionCommand(input: {
  readonly cartId: string;
  readonly approver: CartDeciderInput;
  readonly decision:
    | { readonly kind: 'approve'; readonly droppedCoupon?: DroppedCoupon }
    | { readonly kind: 'reject'; readonly reason: string };
  readonly load: (em: EntityManager) => Promise<Cart>;
}): Command<Cart> {
  const approving = input.decision.kind === 'approve';
  const toState = approving ? 'approved' : 'rejected_by_org_admin';
  return {
    action: approving ? 'cart.approval_approved' : 'cart.approval_rejected',
    objectType: 'cart',
    objectId: input.cartId,
    run: async ({ em }) => {
      const cart = await input.load(em);
      if (cart.approvalStatus !== 'pending') throw notPending(cart);
      refuseOwnCart(cart, input.approver);
      if (cartIsClosed(cart)) throw new CartNoLongerOpen();
      if (input.decision.kind === 'approve') {
        const items = await em.find(CartItem, { cartId: cart.id });
        cart.approvalStatus = 'approved';
        cart.approvedAt = new Date();
        cart.approvedByCustomerAccountId = input.approver.customerAccountId;
        cart.approvedContentsFingerprint = approvedContentsFingerprint(cart, items);
        const dropped = input.decision.droppedCoupon;
        if (dropped && cart.appliedPromotionCode === dropped.code) {
          cart.appliedPromotionCode = null;
          stageCartHistory(em, {
            cartId: cart.id,
            actorType: 'system',
            action: 'coupon_dropped',
            metadata: { ...dropped },
          });
        }
      } else {
        cart.approvalStatus = 'rejected_by_org_admin';
        cart.status = 'rejected';
        cart.rejectedAt = new Date();
        cart.rejectedByActor = `org_admin:${input.approver.customerAccountId}`;
        cart.rejectedReason = input.decision.reason;
      }
      stageCartHistory(em, {
        cartId: cart.id,
        actorType: 'org_admin',
        actorId: input.approver.customerAccountId,
        action: approving ? 'approval_approved' : 'approval_rejected',
        fromState: 'pending',
        toState,
        ...(input.decision.kind === 'reject' ? { reason: input.decision.reason } : {}),
      });
      await em.flush();
      return { result: cart, before: { state: 'pending' }, after: { state: toState } };
    },
  };
}

/**
 * `cart.admin_rejected` — a platform administrator closes a cart that is not yet
 * completed or rejected. `load` is the caller's scoped read (an
 * assignment-scoped administrator reaches only the carts of their
 * Organizations), made on the Command's transaction under a lock.
 */
export function makeCartAdminRejectCommand(input: {
  readonly cartId: string;
  readonly adminUserId: string;
  readonly reason: string;
  readonly load: (em: EntityManager) => Promise<Cart>;
}): Command<Cart> {
  return {
    action: 'cart.admin_rejected',
    objectType: 'cart',
    objectId: input.cartId,
    run: async ({ em }) => {
      const cart = await input.load(em);
      if (cart.status === 'completed' || cart.status === 'rejected') {
        // Issue #86 — its own code, not `VALIDATION_FAILED` with the token
        // `already_terminal` as the message the operator read.
        throw new HttpError(
          422,
          ERROR_CODES.CART_ALREADY_TERMINAL,
          'This cart is already completed or rejected.',
          { cartId: cart.id, status: cart.status },
        );
      }
      const fromState = cart.status;
      cart.status = 'rejected';
      cart.rejectedAt = new Date();
      cart.rejectedByActor = `admin:${input.adminUserId}`;
      cart.rejectedReason = input.reason;
      cart.lastActivityAt = new Date();
      stageCartHistory(em, {
        cartId: cart.id,
        actorType: 'platform_admin',
        actorId: input.adminUserId,
        action: 'admin_rejected',
        fromState,
        toState: 'rejected',
        reason: input.reason,
      });
      await em.flush();
      return { result: cart, before: { state: fromState }, after: { state: 'rejected' } };
    },
  };
}

/**
 * `specs/170-organization-roles/` FR-032 (R-36) — nobody decides on their own
 * pending cart, whatever their role holds. Checked after {@link notPending}.
 */
function refuseOwnCart(cart: Cart, approver: CartDeciderInput): void {
  if (cart.customerAccountId !== null && cart.customerAccountId === approver.customerAccountId) {
    throw new HttpError(
      422,
      ERROR_CODES.CART_APPROVAL_SELF_APPROVE,
      'You cannot approve or reject your own cart.',
      { cartId: cart.id },
    );
  }
}

/**
 * Issue #86 — approve and reject refuse a cart that is not awaiting approval
 * with a code of their own, the cart's approval state in `details`.
 */
function notPending(cart: Cart): HttpError {
  return new HttpError(
    422,
    ERROR_CODES.CART_APPROVAL_NOT_PENDING,
    'This cart is not awaiting approval.',
    { cartId: cart.id, approvalStatus: cart.approvalStatus },
  );
}
