import { describe, expect, it } from 'vitest';
import { ResolveLimiter, resolveAddressBucket, resolveSessionBucket } from './resolve-limiter.js';

/**
 * `specs/213-url-redirects/` T040a, review of PR #2735 (S4) — the limiter when Redis is away: a
 * call that cannot be counted never proceeds, and each failure is logged.
 */
describe('ResolveLimiter with Redis away', () => {
  function limiter(evalImpl: (...args: string[]) => Promise<unknown>, storeDeadlineMs = 50) {
    const errors: string[] = [];
    const calls: string[][] = [];
    const subject = new ResolveLimiter({
      redis: {
        eval: (_script: string, _keys: number, ...rest: string[]) => {
          calls.push(rest);
          return evalImpl(...rest);
        },
      },
      log: { error: (_obj, msg) => errors.push(msg) },
      storeDeadlineMs,
    });
    return { subject, errors, calls };
  }

  it('refuses when the store throws', async () => {
    const { subject, errors } = limiter(async () => {
      throw new Error('connection refused');
    });
    expect(await subject.take('session', null)).toBe(false);
    expect(errors).toHaveLength(1);
  });

  it('refuses when the store misses its deadline, and the late answer is not an unhandled rejection', async () => {
    const { subject, errors } = limiter(
      () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('late')), 100)),
      20,
    );
    const started = Date.now();
    expect(await subject.take('session', '203.0.113.1')).toBe(false);
    expect(Date.now() - started).toBeLessThan(100);
    expect(errors).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 120));
  });

  it.each([['garbage'], [null], [[1]], [2], [{}]])('refuses an unreadable answer %j', async (answer) => {
    const { subject } = limiter(async () => answer);
    expect(await subject.take('session', null)).toBe(false);
  });

  it('proceeds on 1 and names the session bucket, and the address bucket when given', async () => {
    const { subject, calls } = limiter(async () => 1);
    expect(await subject.take('session', null)).toBe(true);
    expect(await subject.take('session', '203.0.113.1')).toBe(true);
    expect(calls[0]?.[0]).toBe(resolveSessionBucket('session'));
    expect(calls[1]?.slice(0, 2)).toEqual([resolveSessionBucket('session'), resolveAddressBucket('203.0.113.1')]);
  });
});
