import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type {
  CustomerAuthenticationAttempt,
  CustomerAuthenticationCheckResult,
  CustomerAuthenticationThrottlePort,
} from '@endora-commerce/contracts';
import { hashPassword } from '@endora-commerce/platform/kernel';
// This test constructs the service itself, over a stubbed `EntityManager`, and
// its stub compares the class it is handed by **identity**. So the entity has
// to be the copy the service under test holds — the package's own source, the
// same specifier the service is imported from below — and not the one off the
// published `entities` array, which is a second class with the same name
// (D-160.6.1). Nothing here composes the platform, so there is only one copy in
// this process and `check:singleton-identity`'s conjunct 1 is false.
import { CustomerAccount } from '../../../../packages/modules/customer_accounts/src/backend/entities/customer-account.entity.js';
import { CustomerPasswordVerificationService } from '../../../../packages/modules/customer_accounts/src/backend/services/customer-account-ports.js';

/**
 * Feature 080, T052 — `customerPasswordVerificationPort`, the customer-side
 * twin of `adminPasswordVerificationPort`.
 *
 * Same repair and same reason: the composition roots read `passwordHash` off
 * this module's entity and compared it themselves. The two are asserted
 * separately rather than in one parametrised file because they are two
 * modules' contracts, and a shared fixture would let one module's regression
 * hide behind the other's green.
 */
function oneAccount(account: CustomerAccount | null): {
  em: () => EntityManager;
  reads: () => Array<Record<string, unknown>>;
} {
  const reads: Array<Record<string, unknown>> = [];
  const em = {
    findOne: async (entity: unknown, where: Record<string, unknown>) => {
      if (entity !== CustomerAccount) {
        throw new Error(
          `customer_accounts queried an entity it does not own: ${String(
            (entity as { name?: string }).name ?? entity,
          )}`,
        );
      }
      reads.push(where);
      if (account === null) return null;
      return where['id'] === account.id ? account : null;
    },
  } as unknown as EntityManager;
  return { em: () => em, reads: () => reads };
}

async function makeAccount(password: string): Promise<CustomerAccount> {
  return {
    id: 'c-1',
    email: 'buyer@example.test',
    passwordHash: await hashPassword(password),
    // The account's organization role (`specs/170-organization-roles/`); the
    // password check reads neither it nor the Organization.
    organizationRoleId: '00000000-0000-4000-8000-0000000170b1',
    deletedAt: null,
  } as unknown as CustomerAccount;
}

/** A throttle that lets every attempt through and records what it was asked. */
function passThroughThrottle(): {
  throttle: CustomerAuthenticationThrottlePort;
  attempts: CustomerAuthenticationAttempt[];
} {
  const attempts: CustomerAuthenticationAttempt[] = [];
  const throttle = {
    verify: vi.fn(
      async (attempt: CustomerAuthenticationAttempt, check: () => Promise<CustomerAuthenticationCheckResult>) => {
        attempts.push(attempt);
        return (await check()).ok;
      },
    ),
    issueKnownDevice: async () => null,
  } as unknown as CustomerAuthenticationThrottlePort;
  return { throttle, attempts };
}

describe('T052 — customerPasswordVerificationPort', () => {
  it('answers true for the password the stored hash was derived from', async () => {
    const { em } = oneAccount(await makeAccount('correct horse battery staple'));
    const port = new CustomerPasswordVerificationService(em, passThroughThrottle().throttle);

    await expect(port.verifyPassword('c-1', 'correct horse battery staple')).resolves.toBe(true);
  });

  it('answers false for a wrong password', async () => {
    const { em } = oneAccount(await makeAccount('correct horse battery staple'));
    const port = new CustomerPasswordVerificationService(em, passThroughThrottle().throttle);

    await expect(port.verifyPassword('c-1', 'correct horse battery stapler')).resolves.toBe(false);
  });

  it('answers false for an unknown id rather than throwing', async () => {
    const { em } = oneAccount(null);
    const port = new CustomerPasswordVerificationService(em, passThroughThrottle().throttle);

    await expect(port.verifyPassword('c-missing', 'anything')).resolves.toBe(false);
  });

  it('looks the account up by id alone, leaving the session question to the session layer', async () => {
    const { em, reads } = oneAccount(await makeAccount('a-long-enough-password'));
    const port = new CustomerPasswordVerificationService(em, passThroughThrottle().throttle);

    await port.verifyPassword('c-1', 'a-long-enough-password');

    expect(reads()).toEqual([{ id: 'c-1' }]);
  });

  it('checks the password through the sign-in attempt limit, under the account’s e-mail address', async () => {
    const { em } = oneAccount(await makeAccount('a-long-enough-password'));
    const { throttle, attempts } = passThroughThrottle();
    const port = new CustomerPasswordVerificationService(em, throttle);

    await expect(port.verifyPassword('c-1', 'a-wrong-password', { knownDevice: 'device-1' })).resolves.toBe(false);
    await expect(port.verifyPassword('c-1', 'a-long-enough-password')).resolves.toBe(true);

    expect(attempts).toEqual([
      { factor: 'password', account: 'buyer@example.test', knownDevice: 'device-1' },
      { factor: 'password', account: 'buyer@example.test' },
    ]);
  });

  it('answers what the attempt limit answers while a wait runs, without comparing', async () => {
    const { em } = oneAccount(await makeAccount('a-long-enough-password'));
    const refusal = Object.assign(new Error('Too many unsuccessful attempts'), { statusCode: 429 });
    const throttle = {
      verify: vi.fn(async () => {
        throw refusal;
      }),
      issueKnownDevice: async () => null,
    } as unknown as CustomerAuthenticationThrottlePort;
    const port = new CustomerPasswordVerificationService(em, throttle);

    await expect(port.verifyPassword('c-1', 'a-long-enough-password')).rejects.toBe(refusal);
  });
});
