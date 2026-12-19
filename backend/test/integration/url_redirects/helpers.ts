import { expect } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { PoolClient } from 'pg';
import type { BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` — the driven interleavings around `url_redirects:rules`, shared by
 * `rules-lock.test.ts` and `concurrent-case-variants.test.ts`. A test holds the lock in an open
 * transaction on a second connection, makes there the change a concurrent writer would make, waits
 * until the write under test is seen waiting for the lock in `pg_locks` — a backend of this app's
 * own pool, not any session of the database — and only then commits.
 *
 * The lock key is the one `UR/src/backend/services/natural-key.ts` (`lockRules`) takes.
 */

export const RULES_LOCK_KEY = 'url_redirects:rules';
export const LOCK_SQL = 'select pg_advisory_xact_lock(hashtextextended(?, 0))';

export interface RulesLockHarness {
  /**
   * Holds the lock on a second connection in an open transaction, runs `change` there, and commits
   * once `write()` is seen waiting for the lock — after `whenWaiting`, when given. Answers the
   * write's response.
   */
  whileHeld<T>(change: (holder: EntityManager) => Promise<void>, write: () => Promise<T>, whenWaiting?: () => Promise<void>): Promise<T>;
  /**
   * Holds the lock on a second connection until `write()` settles or `withinMs` passes, then rolls
   * the holder back. Answers the write's response, or `'still waiting'` when it had not settled.
   */
  heldThroughout<T>(write: () => Promise<T>, withinMs: number): Promise<T | 'still waiting'>;
}

export function rulesLockHarness(h: BackendServerHandle): RulesLockHarness {
  /**
   * Records the backend of every connection this app's own pool hands out from now on — the write
   * under test's among them. A session of another suite waiting on the same lock is not one of
   * them (review of #2726 delta, D2).
   */
  async function trackAppBackends(): Promise<{ pids: ReadonlySet<number>; stop(): void }> {
    const pool = await h.em().getConnection().getNativeClient();
    const pids = new Set<number>();
    // `processID` is the server process the client is connected to, as `pg_backend_pid()` answers it.
    const onAcquire = (client: PoolClient) => {
      const pid = (client as PoolClient & { processID?: number | null }).processID;
      if (typeof pid === 'number') pids.add(pid);
    };
    pool.on('acquire', onAcquire);
    return { pids, stop: () => void pool.off('acquire', onAcquire) };
  }

  /** How many of `pids` wait for `url_redirects:rules` in this database. */
  async function waitingForRulesLock(pids: ReadonlySet<number>): Promise<number> {
    if (pids.size === 0) return 0;
    const list = [...pids];
    const rows = await h
      .em()
      .fork()
      .getConnection()
      .execute<Array<{ n: number }>>(
        `select count(*)::int as n from pg_locks l
          where l.locktype = 'advisory' and not l.granted and l.objsubid = 1
            and l.database = (select oid from pg_database where datname = current_database())
            and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended(?, 0)
            and l.pid in (${list.map(() => '?').join(', ')})`,
        [RULES_LOCK_KEY, ...list],
      );
    return rows[0]!.n;
  }

  /** Polls until one of this app's backends waits for the lock or `pending` settles; answers whether one waited. */
  async function waitsForLock(pending: Promise<unknown>, pids: ReadonlySet<number>): Promise<boolean> {
    let settled = false;
    void pending.then(
      () => (settled = true),
      () => (settled = true),
    );
    for (let i = 0; i < 200 && !settled; i += 1) {
      if ((await waitingForRulesLock(pids)) > 0) return !settled;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  return {
    async whileHeld<T>(change: (holder: EntityManager) => Promise<void>, write: () => Promise<T>, whenWaiting?: () => Promise<void>): Promise<T> {
      const holder = h.em().fork();
      await holder.begin();
      let pending: Promise<T> | undefined;
      try {
        await holder.execute(LOCK_SQL, [RULES_LOCK_KEY]);
        await change(holder);
        const app = await trackAppBackends();
        try {
          pending = write();
          expect(await waitsForLock(pending, app.pids), 'the write did not wait for url_redirects:rules').toBe(true);
        } finally {
          app.stop();
        }
        await whenWaiting?.();
        await holder.commit();
      } catch (error) {
        await holder.rollback().catch(() => undefined);
        if (pending !== undefined) await pending.catch(() => undefined);
        throw error;
      }
      return pending;
    },

    async heldThroughout<T>(write: () => Promise<T>, withinMs: number): Promise<T | 'still waiting'> {
      const holder = h.em().fork();
      await holder.begin();
      try {
        await holder.execute(LOCK_SQL, [RULES_LOCK_KEY]);
        const pending = write();
        let timer: NodeJS.Timeout | undefined;
        const outcome = await Promise.race([
          pending,
          new Promise<'still waiting'>((resolve) => {
            timer = setTimeout(() => resolve('still waiting'), withinMs);
          }),
        ]);
        clearTimeout(timer);
        if (outcome === 'still waiting') {
          // Let the write finish once the lock is gone, so it leaves nothing open behind the test.
          await holder.rollback();
          await pending.catch(() => undefined);
        }
        return outcome;
      } finally {
        if (holder.isInTransaction()) await holder.rollback().catch(() => undefined);
      }
    },
  };
}
