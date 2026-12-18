import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { lockNaturalKeys, naturalKeyLockKey } from './natural-key.js';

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
