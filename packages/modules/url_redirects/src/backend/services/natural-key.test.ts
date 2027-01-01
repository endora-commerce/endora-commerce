import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { HttpError } from '@endora-commerce/platform/http';
import { lockNaturalKeys, lockRules, naturalKeyLockKey, RULES_LOCK_KEY, RULES_LOCK_TIMEOUT } from './natural-key.js';

/**
 * `specs/213-url-redirects/` research R-22 §3 step 1 (owner rulings OD-1, OD-2): one advisory lock
 * per **folded** natural key, so case variants share a lock, keyed by the first 8 bytes (signed) of
 * `sha256('url_redirects:nk' ‖ '\n' ‖ folded key)`, taken in ascending order.
 */
const key = (sourcePath: string, overrides: Partial<{ salesChannelId: string | null; languageCode: string | null }> = {}) => ({
  salesChannelId: '21300000-0000-4000-8000-0000000000a1',
  languageCode: null,
  matchType: 'exact',
  sourcePath,
  sourcePathFolded: sourcePath.toLowerCase(),
  sourceQueryKey: '',
  ...overrides,
});

describe('naturalKeyLockKey / lockNaturalKeys (R-22 §3 step 1)', () => {
  it('derives the lock key from the folded natural key', () => {
    const folded = ['21300000-0000-4000-8000-0000000000a1', '', 'exact', '/foo', ''].join('\n');
    const expected = createHash('sha256').update(`url_redirects:nk\n${folded}`, 'utf8').digest().readBigInt64BE(0);
    expect(naturalKeyLockKey(key('/Foo'))).toBe(expected);
    expect(naturalKeyLockKey(key('/foo'))).toBe(expected);
    expect(naturalKeyLockKey(key('/foo', { salesChannelId: null }))).not.toBe(expected);
  });

  it('takes each distinct lock once, in ascending order', async () => {
    const taken: bigint[] = [];
    const em = { execute: async (_sql: string, params: unknown[]) => void taken.push(BigInt(params[0] as string)) };
    const keys = [key('/b'), key('/A'), key('/a'), key('/c')];
    await lockNaturalKeys(em, keys);
    const expected = [...new Set(keys.map(naturalKeyLockKey))].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    expect(taken).toEqual(expected);
    expect(taken).toHaveLength(3);
  });
});

/**
 * T082 ruling: the import holds `url_redirects:rules` for its whole apply, so a writer waits for it
 * no longer than {@link RULES_LOCK_TIMEOUT} — set for the lock statement alone and put back after
 * it — and a wait that runs out (`55P03`, `lock_not_available`) answers
 * `409 URL_REDIRECT_BULK_CHANGE_IN_PROGRESS`, retryable, not a generic failure.
 */
describe('lockRules (T082 ruling)', () => {
  function recorder(onLock?: () => never) {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const em = {
      execute: async (sql: string, params: unknown[] = []) => {
        statements.push({ sql, params });
        if (sql.includes('current_setting')) return [{ previous: '0' }];
        if (sql.includes('pg_advisory_xact_lock') && onLock !== undefined) onLock();
        return [];
      },
    };
    return { em, statements };
  }

  it('takes the lock under its own lock timeout and puts the previous one back', async () => {
    const { em, statements } = recorder();
    await lockRules(em);
    const lock = statements.findIndex((s) => s.sql.includes('pg_advisory_xact_lock'));
    expect(statements[lock]?.params).toEqual([RULES_LOCK_KEY]);
    const before = statements.slice(0, lock).find((s) => s.sql.includes("set_config('lock_timeout'"));
    const after = statements.slice(lock + 1).find((s) => s.sql.includes("set_config('lock_timeout'"));
    expect(before?.params).toEqual([RULES_LOCK_TIMEOUT]);
    expect(after?.params).toEqual(['0']);
  });

  it('answers 409 URL_REDIRECT_BULK_CHANGE_IN_PROGRESS when the lock timeout runs out', async () => {
    const { em } = recorder(() => {
      throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
    });
    const refused = await lockRules(em).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(HttpError);
    expect(refused).toMatchObject({ statusCode: 409, code: 'URL_REDIRECT_BULK_CHANGE_IN_PROGRESS' });
  });

  it('lets any other failure through as it is', async () => {
    const failure = Object.assign(new Error('connection lost'), { code: '08006' });
    const { em } = recorder(() => {
      throw failure;
    });
    await expect(lockRules(em)).rejects.toBe(failure);
  });
});
