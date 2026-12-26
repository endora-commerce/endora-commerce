import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * Two boot reconcilers racing over the same missing rows (issue #2130).
 *
 * A reconciler reads, finds a row missing and inserts it. Started side by side
 * with `Promise.all`, two of them interleave only if both reads land before
 * either insert, and whether they do is a matter of timing: a test that relies
 * on it can pass over the very race it is there to catch. The barrier removes
 * the timing. Each reconciler's first read of a key waits, after it has
 * returned, until the other reconciler has read the same key, so both have
 * seen "missing" before either writes.
 *
 * It is released after `timeoutMs` whatever happens. Before a fix, the other
 * reconciler may die on the unique violation before it reaches the barrier,
 * and the test has to fail on that error rather than hang.
 */
export interface ReadBarrier {
  arrive(key: string): Promise<void>;
}

export function readBarrier(parties = 2, timeoutMs = 2000): ReadBarrier {
  const gates = new Map<string, { arrived: number; release: () => void; open: Promise<void> }>();
  return {
    arrive(key: string): Promise<void> {
      let gate = gates.get(key);
      if (!gate) {
        let release!: () => void;
        const open = new Promise<void>((resolve) => (release = resolve));
        const timer = setTimeout(release, timeoutMs);
        void open.then(() => clearTimeout(timer));
        gate = { arrived: 0, release, open };
        gates.set(key, gate);
      }
      gate.arrived += 1;
      if (gate.arrived >= parties) gate.release();
      return gate.open;
    },
  };
}

/** The reads {@link gatedEntityManager} can hold. */
export type GatedRead = 'find' | 'findOne' | 'execute';

/**
 * `em`, with its first `find` / `findOne` / `execute` of each key held at
 * `barrier` once it has returned. `keyOf` names the read (`null` for a read
 * that is not raced). A `fork()` of it is gated too, against the same barrier,
 * so a reconciler that forks per call is held the same way.
 */
export function gatedEntityManager(
  em: EntityManager,
  barrier: ReadBarrier,
  keyOf: (method: GatedRead, args: unknown[]) => string | null,
  seen: Set<string> = new Set(),
): EntityManager {
  return new Proxy(em, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (typeof value !== 'function') return value;
      if (prop === 'fork') {
        return (...args: unknown[]) =>
          gatedEntityManager(
            (value as (...a: unknown[]) => EntityManager).apply(target, args),
            barrier,
            keyOf,
            seen,
          );
      }
      if (prop !== 'find' && prop !== 'findOne' && prop !== 'execute') {
        return (value as () => unknown).bind(target);
      }
      return async (...args: unknown[]) => {
        const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        const key = keyOf(prop, args);
        if (key !== null && !seen.has(key)) {
          seen.add(key);
          await barrier.arrive(key);
        }
        return result;
      };
    },
  });
}

/**
 * Two boot seeds, the second started while the first has written its rows and not committed them:
 * the window in which a seed that only looks for its rows finds none. For a seed that waits for the
 * other one, where {@link readBarrier} would hold both. The first commits once the second waits for
 * a lock, or after `timeoutMs` for one that does not wait. A failure of either is this call's.
 */
export async function secondWhileFirstIsOpen(
  em: EntityManager,
  seed: (em: EntityManager) => Promise<unknown>,
  timeoutMs = 2000,
): Promise<void> {
  const first = em.fork();
  await first.begin();
  let second: Promise<unknown> = Promise.resolve();
  try {
    await seed(first);
    let settled = false;
    second = seed(em.fork()).finally(() => (settled = true));
    second.catch(() => undefined);
    const until = Date.now() + timeoutMs;
    const watch = em.fork();
    while (!settled && Date.now() < until) {
      const waiting = await watch.execute(
        `select 1 from pg_stat_activity where "datname" = current_database() and "wait_event_type" = 'Lock' limit 1`,
      );
      if (waiting.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await first.commit();
  } catch (err) {
    await first.rollback();
    throw err;
  }
  await second;
}
