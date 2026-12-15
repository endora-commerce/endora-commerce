import { describe, expect, it } from 'vitest';
import type { AuditPort } from '../ports/audit.js';
import type { PlatformLogger } from '../logging.js';
import {
  AuthenticationAttemptThrottle,
  type AttemptCounterStore,
  type AttemptThrottleProfile,
} from './attempt-throttle.js';

/**
 * Issue #2502 — the throttle's audit entry has no actor and names the account
 * it throttled. For a customer account that is a customer-caused entry, which
 * carries no IP (`specs/conventions/audit-state.md` §7); an administrator
 * profile opts in to keeping it. The log line keeps the address either way.
 */
function profile(auditAddress: boolean | undefined): AttemptThrottleProfile {
  return {
    keyPrefix: 'test-throttle:v1:',
    factors: { password: 'email' },
    countAddress: true,
    throttled: { code: 'ADMIN_AUTHENTICATION_THROTTLED', message: 'throttled' },
    unavailable: { code: 'ADMIN_AUTHENTICATION_UNAVAILABLE', message: 'unavailable' },
    objectType: 'test_account',
    subjectLogKey: 'testAccountId',
    auditActions: { throttled: 'test_account.throttled', cleared: 'test_account.cleared' },
    logMessages: { subject: 'test throttle', throttled: 'throttled', cleared: 'cleared' },
    ...(auditAddress === undefined ? {} : { auditAddress }),
  };
}

function harness(auditAddress: boolean | undefined) {
  const audits: Array<Record<string, unknown>> = [];
  const warnings: Array<Record<string, unknown>> = [];
  const redis: AttemptCounterStore = {
    eval: async (source) => {
      if (source.includes('ZADD')) return [1, 0];
      // The failure starts a delay for the address counter.
      return source.includes('mask') ? [60_000, 2] : 1;
    },
    scan: async () => ['0', []],
    del: async (...keys) => keys.length,
  };
  const log = {
    info: () => undefined,
    warn: (obj: Record<string, unknown>) => {
      warnings.push(obj);
    },
    error: () => undefined,
  } as unknown as PlatformLogger;
  const throttle = new AuthenticationAttemptThrottle({
    profile: profile(auditAddress),
    redis,
    auditLog: {
      record: async (input: Record<string, unknown>) => {
        audits.push(input);
      },
    } as unknown as AuditPort,
    log,
    credentialOf: async () => null,
    now: () => 1_000_000,
  });
  const fail = () =>
    throttle.verify({ factor: 'password', account: 'someone@example.test', ip: '203.0.113.9' }, async () => ({
      ok: false,
      subjectId: 'acc-1',
    }));
  return { audits, warnings, fail };
}

describe('AuthenticationAttemptThrottle — the address on the throttled entry (issue #2502)', () => {
  it('records no address on the entry of a profile that does not opt in', async () => {
    const h = harness(undefined);
    await h.fail();

    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).not.toHaveProperty('ipAddress');
    expect(h.warnings[0]).toMatchObject({ ip: '203.0.113.9' });
  });

  it('records no address on the entry of a profile that opts out', async () => {
    const h = harness(false);
    await h.fail();

    expect(h.audits[0]).not.toHaveProperty('ipAddress');
    expect(h.warnings[0]).toMatchObject({ ip: '203.0.113.9' });
  });

  it('records the address on the entry of a profile that opts in', async () => {
    const h = harness(true);
    await h.fail();

    expect(h.audits[0]).toMatchObject({ objectId: 'acc-1', ipAddress: '203.0.113.9' });
    expect(h.warnings[0]).toMatchObject({ ip: '203.0.113.9' });
  });
});
