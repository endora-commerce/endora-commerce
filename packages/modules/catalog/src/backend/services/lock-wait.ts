import type { EntityManager } from '@mikro-orm/postgresql';

/** PostgreSQL's `lock_not_available`, raised when `lock_timeout` elapses. */
const LOCK_NOT_AVAILABLE = '55P03';

/** PostgreSQL's `deadlock_detected`: it ended this transaction so that the others can go on. */
const DEADLOCK_DETECTED = '40P01';

const sqlStateOf = (err: unknown): unknown => (err as { code?: unknown })?.code ?? (err as { cause?: { code?: unknown } })?.cause?.code;

/** Whether a lock statement failed because `lock_timeout` elapsed. */
export const lockNotAvailable = (err: unknown): boolean => sqlStateOf(err) === LOCK_NOT_AVAILABLE;

/** Whether PostgreSQL ended the transaction to resolve a deadlock. */
export const deadlockDetected = (err: unknown): boolean => sqlStateOf(err) === DEADLOCK_DETECTED;

/**
 * Runs `take` with every lock wait bounded by `timeout`, then puts the transaction's own
 * `lock_timeout` back: what the caller does next waits as long as the caller decided. A wait that
 * ran out has failed the transaction, so there is nothing to put back then.
 */
export async function withLockTimeout(em: EntityManager, timeout: string, take: () => Promise<void>): Promise<void> {
  const [previous] = await em.execute<Array<{ value: string }>>(`select current_setting('lock_timeout') as "value"`);
  const set = (value: string): Promise<unknown> => em.execute(`select set_config('lock_timeout', ?, true)`, [value]);
  await set(timeout);
  await take();
  await set(previous?.value ?? '0');
}
