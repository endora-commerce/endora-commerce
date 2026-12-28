import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, returnCaseOrderLockKey } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/** How long a settlement waits for another settlement of the same order. */
const SETTLEMENT_LOCK_TIMEOUT = '15s';
/** PostgreSQL's `lock_not_available`, raised when `lock_timeout` elapses. */
const LOCK_NOT_AVAILABLE = '55P03';

/**
 * Runs `work` as the only settlement of an order at a time (issue #417, review
 * of PR #423). The lock is the one case creation takes, keyed by the order, held
 * on a connection of its own: the ports `work` calls keep their own units of
 * work. One that waits longer than {@link SETTLEMENT_LOCK_TIMEOUT} is refused as
 * retryable, with nothing written, rather than holding a connection the one it
 * waits for may need.
 */
export async function withOrderSettlementLock<T>(em: EntityManager, orderId: string, work: () => Promise<T>): Promise<T> {
  const connection = em.getConnection();
  return connection.transactional(async (lock) => {
    await connection.execute(`select set_config('lock_timeout', ?, true)`, [SETTLEMENT_LOCK_TIMEOUT], 'all', lock);
    try {
      await connection.execute('select pg_advisory_xact_lock(hashtext(?))', [returnCaseOrderLockKey(orderId)], 'all', lock);
    } catch (err) {
      if ((err as { code?: string }).code !== LOCK_NOT_AVAILABLE) throw err;
      throw new HttpError(
        409,
        ERROR_CODES.RETURN_SETTLEMENT_IN_PROGRESS,
        'Another return of this order is being settled. Try again in a moment.',
        { orderId },
      );
    }
    return work();
  });
}
