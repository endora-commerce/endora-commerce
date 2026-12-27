import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type CartItemRecord, type CartRecord } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { assertMergeWritable } from '@endora-commerce/platform/tenancy';
import type { Cart } from '../entities/cart.entity.js';
import type { CartItem } from '../entities/cart-item.entity.js';
import { stageCartHistory } from './cart-audit-service.js';

/**
 * What another request may have done to a cart while an order was placed from it
 * (issue #3526): placement reads the cart at its start and closes it just before
 * the payment is opened, and the two are compared here.
 */

/** `409 VERSION_CONFLICT` (`cart_changed`): the cart is not the one the order was judged on. */
export class CartChangedWhileOrdering extends HttpError {
  constructor(cartId: string) {
    super(
      409,
      ERROR_CODES.VERSION_CONFLICT,
      'Your cart changed while you were ordering. Review your cart and place the order again.',
      { code: 'cart_changed', cartId },
    );
  }
}

/**
 * `409 VERSION_CONFLICT` (`cart_ordered`): another order was placed from the
 * cart. It carries no order id, only that there is an order.
 */
export class CartAlreadyOrdered extends HttpError {
  constructor(cartId: string) {
    super(
      409,
      ERROR_CODES.VERSION_CONFLICT,
      'The order from this cart has already been placed. You will find it in your orders.',
      { code: 'cart_ordered', cartId },
    );
  }
}

/** What an order is allowed and priced on, of the cart itself. */
const JUDGED_OF_CART = [
  'status',
  'customerAccountId',
  'organizationId',
  'salesChannelId',
  'approvalStatus',
  'appliedPromotionCode',
  'buyingForOrganizationId',
  'buyingForTerms',
  'sourceQuoteRequestId',
] as const satisfies readonly (keyof CartRecord)[];

/** What an order is allowed and priced on, of a line: all it copies onto the order line. */
const JUDGED_OF_LINE = [
  'productId',
  'variantId',
  'quantity',
  'unitPrice',
  'currency',
  'packagingUnitId',
  'packagingUnitName',
  'packagingUnitBaseQuantity',
  'quoteSeededQuantity',
  'agreedUnitPrice',
  'agreedCurrency',
  'quoteRequestId',
  'priceSource',
] as const satisfies readonly (keyof CartItemRecord)[];

export function changedCart(judged: CartRecord, now: CartRecord): boolean {
  return JUDGED_OF_CART.some((key) => (judged[key] ?? null) !== (now[key] ?? null));
}

export function changedLine(judged: CartItemRecord, now: CartItemRecord): boolean {
  return JUDGED_OF_LINE.some((key) => (judged[key] ?? null) !== (now[key] ?? null));
}

/**
 * Puts the lines added while `closed` was being ordered from into the buyer's
 * next cart, opened here on the placement's transaction. They keep the price
 * they were added at; the next cart read and the next order judge them there.
 */
export async function moveToNextCart(em: EntityManager, closed: Cart, added: readonly CartItem[]): Promise<void> {
  // command-coverage-ignore: the basket half of an order placement, audited as
  // one operation by `orders` (see `completeCart`); the next cart's own
  // history rows are staged below.
  // The Organization is written in SQL: a merge's freeze is asked first (FR-047).
  assertMergeWritable('organization', closed.organizationId);
  const id = randomUUID();
  const now = new Date();
  await em.execute(
    `insert into "carts"
       ("id", "customer_account_id", "organization_id", "sales_channel_id",
        "status", "approval_status", "last_activity_at", "version", "created_at", "updated_at")
     values (?, ?, ?, ?, 'active', 'not_required', ?, 1, ?, ?)`,
    [id, closed.customerAccountId ?? null, closed.organizationId ?? null, closed.salesChannelId ?? null, now, now, now],
  );
  for (const line of added) {
    line.cartId = id;
    stageCartHistory(em, {
      cartId: id,
      ...(closed.customerAccountId
        ? { actorType: 'customer' as const, actorId: closed.customerAccountId }
        : { actorType: 'system' as const }),
      action: 'line_added',
      metadata: {
        productId: line.productId,
        ...(line.variantId ? { variantId: line.variantId } : {}),
        quantity: line.quantity,
        fromCartId: closed.id,
      },
    });
  }
  await em.flush();
}
