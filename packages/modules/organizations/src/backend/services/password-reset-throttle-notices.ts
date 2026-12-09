import { createHash } from 'node:crypto';

/**
 * Owner ruling of 2026-12-09 — a password-reset request the throttle refuses
 * queues a `throttled` job, so the worker can write the
 * `customer_account.authentication_throttled` audit entry when an account has
 * the address. Every request of a delay is refused, so the queue would grow
 * with the requests; this claim admits **one** job per address per delay.
 *
 * One `SET … EX <delay> NX` per refused request: the first refusal of a delay
 * sets the key and is answered `true`, every later one finds it and is answered
 * `false`, and the key expires with the delay, so the next delay is claimed
 * afresh. The key carries a digest of the folded address, never the address.
 */

/** The one Redis command the claim needs, as ioredis declares it. */
export interface ThrottleNoticeStore {
  set(key: string, value: string, expiry: 'EX', seconds: number, mode: 'NX'): Promise<'OK' | null>;
}

const KEY_PREFIX = 'organizations:password-reset-throttled:v1:';

export class PasswordResetThrottleNotices {
  constructor(private readonly redis: ThrottleNoticeStore) {}

  /**
   * Whether this refusal is the first for `normalizedEmail` in a delay of
   * `delaySeconds` — and so the one that queues a job. Never a claim without an
   * expiry: under one second counts as one.
   */
  async claim(normalizedEmail: string, delaySeconds: number): Promise<boolean> {
    const key = KEY_PREFIX + createHash('sha256').update(normalizedEmail).digest('hex');
    const seconds = Math.max(1, Math.ceil(delaySeconds));
    return (await this.redis.set(key, '1', 'EX', seconds, 'NX')) === 'OK';
  }
}
