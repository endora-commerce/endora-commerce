import { AsyncLocalStorage } from 'node:async_hooks';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { CART_LOCK_WAIT_MS } from '../commands/cart-row-lock.js';

/** The database connections a transaction of each kind holds until it ends. */
export const CONNECTIONS_HELD = {
  /** An order: its one transaction. */
  placement: 1,
  /** A cart sent as a quote request: the cart's transaction and the quote request's. */
  conversion: 2,
} as const;

/** The driver's own default, for a caller that hands no pool. */
const DEFAULT_POOL_MAX = 10;

/** `409 VERSION_CONFLICT` (`checkout_busy`): no turn came in time. Nothing was started. */
export class CheckoutBusy extends HttpError {
  constructor() {
    super(
      409,
      ERROR_CODES.VERSION_CONFLICT,
      'The shop is very busy right now. Nothing was ordered or sent, and nothing was charged. Try again in a moment.',
      { code: 'checkout_busy' },
    );
  }
}

/** The part of a pool of `max` connections that orders and conversions may hold together. */
export function connectionBudget(max: number): number {
  return Math.max(CONNECTIONS_HELD.conversion, Math.floor(max * 0.6));
}

/** The size of the pool `emFactory`'s connections come from. */
export async function connectionPoolMax(emFactory: () => EntityManager): Promise<number> {
  const pool = (await emFactory().getConnection().getNativeClient()) as unknown as { readonly options: { readonly max: number } };
  return pool.options.max;
}

interface Waiting {
  readonly need: number;
  readonly enter: () => void;
}

/**
 * Orders and conversions of a cart, taking turns in one process. Together they
 * may hold only a part of the pool ({@link connectionBudget}); the rest stays
 * free for their own reads and for every other request.
 *
 * Turns are given in the order they were asked for: a conversion, which needs
 * two connections and gets both at once, is not passed by orders that need one.
 * Who waits holds no connection. One that got no turn within `waitMs` is
 * refused with {@link CheckoutBusy}, never started. A body that asks again, for
 * an order placed by a hook of another, runs within the turn it has.
 */
export class ConnectionTurns {
  readonly #turn = new AsyncLocalStorage<{ open: boolean }>();
  readonly #waiting = new Set<Waiting>();
  #free: number | undefined;

  constructor(
    private readonly poolMax: () => Promise<number> = async () => DEFAULT_POOL_MAX,
    private readonly waitMs: number = CART_LOCK_WAIT_MS,
  ) {}

  /** `body` is handed the milliseconds left of the one wait. */
  async run<T>(need: number, body: (leftMs: number) => Promise<T>): Promise<T> {
    if (this.#turn.getStore()?.open) return body(this.waitMs);
    const until = Date.now() + this.waitMs;
    if (this.#free === undefined) {
      const budget = connectionBudget(await this.poolMax());
      this.#free ??= budget;
    }
    await this.#take(need, Math.max(1, until - Date.now()));
    const turn = { open: true };
    try {
      return await this.#turn.run(turn, () => body(Math.max(1, until - Date.now())));
    } finally {
      // Work the body left behind asks for a turn of its own.
      turn.open = false;
      this.#free! += need;
      this.#admit();
    }
  }

  #take(need: number, waitMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const one: Waiting = {
        need,
        enter: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      const timer = setTimeout(() => {
        this.#waiting.delete(one);
        reject(new CheckoutBusy());
        // It may have been the one the others waited behind.
        this.#admit();
      }, waitMs);
      this.#waiting.add(one);
      this.#admit();
    });
  }

  /** Lets in, from the front, every one that fits, and stops at the first that does not. */
  #admit(): void {
    for (const one of this.#waiting) {
      if (one.need > this.#free!) return;
      this.#waiting.delete(one);
      this.#free! -= one.need;
      one.enter();
    }
  }
}
