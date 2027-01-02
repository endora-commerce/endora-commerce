/**
 * How many connections one process may open to PostgreSQL: `DATABASE_POOL_MAX`,
 * read by the ORM configuration itself so that no entry point can leave it
 * without effect.
 */

/** The driver's own default, kept. */
export const DEFAULT_DATABASE_POOL_MAX = 10;

/** Orders and carts sent as quote requests keep up to two connections and read on another. */
const LEAST_WORKABLE = 3;

export interface DatabasePoolSize {
  readonly max: number;
  /** One sentence when the value was not used, or is used and too small. */
  readonly warning?: string;
}

export function parseDatabasePoolMax(value: string | undefined): DatabasePoolSize {
  const written = (value ?? '').trim();
  if (written === '') return { max: DEFAULT_DATABASE_POOL_MAX };
  const max = /^\d+$/.test(written) ? Number(written) : 0;
  if (max < 1 || !Number.isSafeInteger(max)) {
    return {
      max: DEFAULT_DATABASE_POOL_MAX,
      warning:
        `DATABASE_POOL_MAX is ${JSON.stringify(written)}, not a positive whole number: ` +
        `the default of ${String(DEFAULT_DATABASE_POOL_MAX)} connections applies.`,
    };
  }
  if (max < LEAST_WORKABLE) {
    return {
      max,
      warning:
        `DATABASE_POOL_MAX is ${String(max)}, which leaves no free connection for the reads made while an order ` +
        `is written, so orders can fail. Set it to at least ${String(LEAST_WORKABLE)}; ` +
        `the default is ${String(DEFAULT_DATABASE_POOL_MAX)}.`,
    };
  }
  return { max };
}
