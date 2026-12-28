import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { deadlockDetected, lockNotAvailable, withLockTimeout } from './lock-wait.js';

describe('waiting for a lock (issue #3268)', () => {
  it('tells an elapsed wait from a deadlock, also behind the ORM’s own error', () => {
    for (const wrap of [(e: object) => e, (e: object) => ({ cause: e })]) {
      expect([lockNotAvailable(wrap({ code: '55P03' })), deadlockDetected(wrap({ code: '55P03' }))]).toEqual([true, false]);
      expect([lockNotAvailable(wrap({ code: '40P01' })), deadlockDetected(wrap({ code: '40P01' }))]).toEqual([false, true]);
    }
    expect([lockNotAvailable(new Error('x')), deadlockDetected(undefined)]).toEqual([false, false]);
  });

  it('bounds the wait and puts the caller’s own timeout back', async () => {
    const seen: string[] = [];
    let value = '7s';
    const em = {
      execute: async (sql: string, params?: string[]) => {
        if (sql.includes('set_config')) value = params![0]!;
        return [{ value }];
      },
    } as unknown as EntityManager;
    await withLockTimeout(em, '5s', async () => void seen.push(value));
    expect([seen, value]).toEqual([['5s'], '7s']);
  });
});
