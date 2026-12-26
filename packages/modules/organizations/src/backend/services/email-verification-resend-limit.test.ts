import { describe, expect, it } from 'vitest';
import { EMAIL_VERIFICATION_DAILY_LIMIT, EMAIL_VERIFICATION_RESEND_LIMIT, EmailVerificationResendLimit } from './email-verification-resend-limit.js';

/** Issue #3174 — *Send again*: five an hour per account and per address, ten a day per address, and nothing sent uncounted. */

function limiter(mode: 'answer' | 'reject' | 'hang' = 'answer') {
  const counters = new Map<string, number>();
  const errors: object[] = [];
  const limit = new EmailVerificationResendLimit({
    redis: {
      async eval(_script, _keys, ...[key]) {
        if (mode === 'reject') throw new Error('ECONNREFUSED');
        if (mode === 'hang') return new Promise<never>(() => undefined);
        counters.set(key!, (counters.get(key!) ?? 0) + 1);
        return [counters.get(key!), 3600];
      },
    },
    log: { info: () => undefined, warn: () => undefined, error: (obj: object) => void errors.push(obj) },
    storeDeadlineMs: 20,
  });
  return { limit, counters, errors };
}

const spend = async (limit: EmailVerificationResendLimit, account: { id: string; email: string }) => {
  for (let i = 0; i < EMAIL_VERIFICATION_RESEND_LIMIT.max; i += 1) expect(await limit.admits(account)).toBe(true);
};

describe('EmailVerificationResendLimit', () => {
  it('admits five an hour and no sixth', async () => {
    const { limit } = limiter();
    expect(EMAIL_VERIFICATION_RESEND_LIMIT).toEqual({ max: 5, windowSeconds: 3600 });
    await spend(limit, { id: 'a', email: 'ola@example.test' });
    expect(await limit.admits({ id: 'a', email: 'ola@example.test' })).toBe(false);
  });

  it('counts the account whatever its address is, and the address whatever account has it', async () => {
    const { limit } = limiter();
    await spend(limit, { id: 'a', email: 'ola@example.test' });
    expect(await limit.admits({ id: 'a', email: 'new@example.test' })).toBe(false);
    expect(await limit.admits({ id: 'b', email: 'OLA@example.test' })).toBe(false);
    expect(await limit.admits({ id: 'c', email: 'third@example.test' })).toBe(true);
  });

  it('admits ten a day to one address, and counts no request the hour refused', async () => {
    const { limit, counters } = limiter();
    const nextHour = () => {
      for (const key of [...counters.keys()]) if (!key.includes('-day:')) counters.delete(key);
    };
    const ola = { id: 'a', email: 'ola@example.test' };
    expect(EMAIL_VERIFICATION_DAILY_LIMIT).toEqual({ max: 10, windowSeconds: 86_400 });
    await spend(limit, ola);
    for (let i = 0; i < 20; i += 1) expect(await limit.admits(ola)).toBe(false);
    nextHour();
    await spend(limit, ola);
    nextHour();
    expect(await limit.admits(ola)).toBe(false);
    expect(await limit.admits({ id: 'b', email: 'OLA@example.test' })).toBe(false);
    expect(await limit.admits({ id: 'c', email: 'third@example.test' })).toBe(true);
  });

  it('keeps no address in Redis', async () => {
    const { limit, counters } = limiter();
    await limit.admits({ id: 'a', email: 'ola@example.test' });
    expect([...counters.keys()].join(' ')).not.toContain('example.test');
  });

  it.each(['reject', 'hang'] as const)('admits nothing it could not count (%s), and says so', async (mode) => {
    const { limit, errors } = limiter(mode);
    expect(await limit.admits({ id: 'a', email: 'ola@example.test' })).toBe(false);
    expect(errors).toHaveLength(2);
  });
});
