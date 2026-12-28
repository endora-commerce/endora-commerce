import { LockMode, type FilterQuery } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { Cart } from '../entities/cart.entity.js';

/**
 * How long a buyer's or an operator's write waits for a cart another request
 * holds. An order holds its cart until it is placed, a payment provider's
 * answer included, so the wait needs an end of its own.
 */
export const CART_LOCK_WAIT_MS = 10_000;
export const CART_LOCK_WAIT = `${CART_LOCK_WAIT_MS}ms`;

/** `409 VERSION_CONFLICT` (`cart_busy`): the cart was held for longer than {@link CART_LOCK_WAIT}. */
export class CartBusy extends HttpError {
  constructor() {
    super(
      409,
      ERROR_CODES.VERSION_CONFLICT,
      'This cart is being ordered or sent as a quote request right now. Try again in a moment.',
      { code: 'cart_busy' },
    );
  }
}

/**
 * The cart `where` names, read again on `em`'s transaction and locked until it
 * ends; `null` when there is none. A wait longer than `wait` is refused
 * ({@link CartBusy}). The transaction's own `lock_timeout` is put back, so the
 * bound is this lock's alone. `refresh` is for a manager that read the cart
 * before: its copy is replaced by the row as it is now.
 */
export async function lockCart(
  em: EntityManager,
  where: FilterQuery<Cart>,
  options: { readonly wait?: string; readonly refresh?: boolean } = {},
): Promise<Cart | null> {
  const [before] = await em.execute<Array<{ value: string }>>(`select current_setting('lock_timeout') as "value"`);
  await setLockTimeout(em, options.wait ?? CART_LOCK_WAIT);
  let cart: Cart | null;
  try {
    cart = await em.findOne(Cart, where, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: options.refresh ?? false });
  } catch (err) {
    if (lockTimedOut(err)) throw new CartBusy();
    throw err;
  }
  await setLockTimeout(em, before?.value ?? '0');
  return cart;
}

const setLockTimeout = (em: EntityManager, value: string): Promise<unknown> =>
  em.execute(`select set_config('lock_timeout', ?, true)`, [value]);

/** PostgreSQL's `lock_not_available`, on the driver's error or the one it is wrapped in. */
function lockTimedOut(err: unknown): boolean {
  const { code, cause } = (err ?? {}) as { code?: unknown; cause?: { code?: unknown } | null };
  return code === '55P03' || cause?.code === '55P03';
}
