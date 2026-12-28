import { CART_LOCK_WAIT_MS, CartBusy } from '../commands/cart-row-lock.js';

/**
 * How many conversions of a cart to a quote request one process runs at a time.
 * A conversion holds its cart on one database connection while the quote request
 * is written and read for on others, so as many conversions as the pool has
 * connections would wait for each other, and everything else in the process with
 * them.
 */
export const CONVERSIONS_AT_ONCE = 2;

/**
 * Runs at most `size` bodies at a time, in the order they came. The others wait
 * in memory, without a connection. The wait for a place and the wait for the
 * cart share one end: `body` is handed the milliseconds that are left, and one
 * that gets no place by then is refused with {@link CartBusy}, never started.
 */
export class ConversionSlots {
  #free: number;
  readonly #waiting = new Set<() => void>();

  constructor(
    size: number = CONVERSIONS_AT_ONCE,
    private readonly waitMs: number = CART_LOCK_WAIT_MS,
  ) {
    this.#free = size;
  }

  async run<T>(body: (leftMs: number) => Promise<T>): Promise<T> {
    const until = Date.now() + this.waitMs;
    await this.#take();
    try {
      return await body(Math.max(1, until - Date.now()));
    } finally {
      this.#release();
    }
  }

  #take(): Promise<void> {
    if (this.#free > 0) {
      this.#free -= 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const enter = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.#waiting.delete(enter);
        reject(new CartBusy());
      }, this.waitMs);
      this.#waiting.add(enter);
    });
  }

  /** Hands the place to the one that has waited longest, or frees it. */
  #release(): void {
    const [next] = this.#waiting;
    if (!next) {
      this.#free += 1;
      return;
    }
    this.#waiting.delete(next);
    next();
  }
}
