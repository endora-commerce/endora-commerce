import { describe, expect, it } from 'vitest';
import { PasswordResetThrottleNotices } from './password-reset-throttle-notices.js';

/**
 * Owner ruling of 2026-12-09 — a password-reset request the throttle refuses
 * queues one `throttled` job per address per delay, however many requests the
 * delay refuses. This claim is what keeps the count at one.
 */
describe('PasswordResetThrottleNotices', () => {
  function fakeRedis() {
    const keys = new Map<string, number>();
    const calls: unknown[][] = [];
    return {
      calls,
      redis: {
        set: async (...args: unknown[]) => {
          calls.push(args);
          const [key, , , seconds] = args as [string, string, string, number, string];
          if (keys.has(key)) return null;
          keys.set(key, seconds);
          return 'OK' as const;
        },
      },
    };
  }

  it('admits the first refusal of an address in a delay and no later one', async () => {
    const r = fakeRedis();
    const notices = new PasswordResetThrottleNotices(r.redis);

    expect(await notices.claim('buyer@example.test', 900)).toBe(true);
    expect(await notices.claim('buyer@example.test', 899)).toBe(false);
    expect(await notices.claim('other@example.test', 900)).toBe(true);
  });

  it('holds the claim for the length of the delay, under a key that does not spell the address', async () => {
    const r = fakeRedis();
    const notices = new PasswordResetThrottleNotices(r.redis);

    await notices.claim('buyer@example.test', 900);
    await notices.claim('someone@example.test', 0);

    const [first, second] = r.calls as Array<[string, string, string, number, string]>;
    expect(first![0]).not.toContain('buyer');
    expect(first!.slice(2)).toEqual(['EX', 900, 'NX']);
    expect(second![3], 'never a claim without an expiry').toBe(1);
  });
});
