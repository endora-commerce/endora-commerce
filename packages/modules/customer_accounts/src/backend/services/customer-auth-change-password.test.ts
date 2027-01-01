import { describe, expect, it } from 'vitest';
import type { AuthSessionPort } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { hashPassword, verifyPassword, type RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { PasswordResetToken } from '../entities/password-reset-token.entity.js';
import { CUSTOMER_ACCOUNT_AUDIT_KEYS } from './customer-account-audit-state.js';
import { CustomerAuthService } from './customer-auth-service.js';

/**
 * Issue #2474 — a customer's own password change is the
 * `customer_account.change_password` Command. The new password is hashed and
 * the current one checked before the Command's transaction opens; the Command
 * writes the hash, stamps `passwordSetAt` and retires the account's outstanding
 * reset tokens on its transaction, and the Command Bus writes its one audit
 * entry there. The service writes no entry by hand. The other sessions and the
 * pending logins are ended after the commit, as before.
 *
 * The entry names the account and the path (`via: 'self_service'`), never the
 * e-mail address, a password or a hash (`specs/conventions/audit-state.md`).
 */

const ACCOUNT_ID = '00000000-0000-4000-8000-000000247401';
const EMAIL = 's2474-change@example.test';
const CURRENT = 'S2474-current-password';
const NEXT = 'S2474-next-password';

async function world() {
  const account = Object.assign(new CustomerAccount(), {
    id: ACCOUNT_ID,
    email: EMAIL,
    passwordHash: await hashPassword(CURRENT),
    passwordSetAt: null,
    organizationId: '00000000-0000-4000-8000-000000247402',
    deletedAt: null,
    blockedAt: null,
  });
  const token = Object.assign(new PasswordResetToken(), {
    id: '00000000-0000-4000-8000-000000247403',
    customerAccountId: ACCOUNT_ID,
    consumedAt: null,
  });
  const steps: string[] = [];
  let transactionOpen = false;
  const em = {
    findOne: async (entity: unknown, where: Record<string, unknown>) => {
      if (entity !== CustomerAccount) throw new Error('test: only the account is read');
      return where['id'] === ACCOUNT_ID ? account : null;
    },
    find: async (entity: unknown) => {
      if (entity !== PasswordResetToken) throw new Error('test: only reset tokens are listed');
      steps.push(transactionOpen ? 'retire-in-transaction' : 'retire-outside');
      return token.consumedAt === null ? [token] : [];
    },
    flush: async () => {
      steps.push(transactionOpen ? 'flush-in-transaction' : 'flush-outside');
    },
  };
  const tx = {
    ...em,
    transactional: async <T>(fn: (inner: typeof em) => Promise<T>): Promise<T> => {
      transactionOpen = true;
      steps.push('begin');
      try {
        return await fn(em);
      } finally {
        transactionOpen = false;
        steps.push('end');
      }
    },
  };
  const entries: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (onEm: unknown, input: RecordAuditInput) => {
      if (!transactionOpen || onEm !== em) throw new Error('test: the entry is written on the transaction');
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async () => {
      throw new Error('test: no entry is written outside the transaction');
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: () => undefined };
  const commandBus = new CommandBus({ em: { fork: () => tx } } as never, audit as never, events as never);
  const withdrawn: string[] = [];
  const sessions = {
    loadSession: async () => null,
    destroyAllForCustomer: async (id: string) => {
      steps.push('withdraw');
      withdrawn.push(id);
    },
  } as unknown as AuthSessionPort;
  const service = new CustomerAuthService(() => em as never, sessions, undefined, commandBus as never);
  return { account, token, entries, steps, withdrawn, service };
}

const asCustomerRequest = <T>(fn: () => Promise<T>) => withSystemScope('test: a customer changes the password', fn);

describe('customerAuthService.changePassword — the customer_account.change_password Command (#2474)', () => {
  it('writes the hash, the stamp and the retired tokens on the Command, with one entry from the bus', async () => {
    const w = await world();

    await asCustomerRequest(() => w.service.changePassword(ACCOUNT_ID, CURRENT, NEXT));

    expect(await verifyPassword(w.account.passwordHash, NEXT)).toBe(true);
    expect(w.account.passwordSetAt).toBeInstanceOf(Date);
    expect(w.token.consumedAt).toBeInstanceOf(Date);
    expect(w.entries).toHaveLength(1);
    expect(w.entries[0]).toMatchObject({
      action: 'customer_account.change_password',
      objectType: 'customer_account',
      objectId: ACCOUNT_ID,
      stateBefore: null,
      stateAfter: { via: 'self_service' },
    });
    // The writes and the entry commit together, and the sessions end after the commit.
    expect(w.steps).toEqual(['begin', 'retire-in-transaction', 'flush-in-transaction', 'end', 'withdraw']);
    expect(w.withdrawn).toEqual([ACCOUNT_ID]);
  });

  it('records no e-mail, password or hash, and only keys the module allows', async () => {
    const w = await world();
    const previousHash = w.account.passwordHash;

    await asCustomerRequest(() => w.service.changePassword(ACCOUNT_ID, CURRENT, NEXT));

    expectNoAuditValues(w.entries, [EMAIL, CURRENT, NEXT, previousHash, w.account.passwordHash, 'argon2']);
    const keys = w.entries.flatMap((e) => [...Object.keys(e.stateBefore ?? {}), ...Object.keys(e.stateAfter ?? {})]);
    expect(keys.filter((key) => !CUSTOMER_ACCOUNT_AUDIT_KEYS.has(key))).toEqual([]);
  });

  it('a wrong current password runs no Command, writes nothing and ends nothing', async () => {
    const w = await world();
    const previousHash = w.account.passwordHash;

    await expect(
      asCustomerRequest(() => w.service.changePassword(ACCOUNT_ID, 'not-the-password', NEXT)),
    ).rejects.toMatchObject({ statusCode: 401, code: 'CURRENT_PASSWORD_INVALID' });

    expect(w.account.passwordHash).toBe(previousHash);
    expect(w.token.consumedAt).toBeNull();
    expect(w.entries).toEqual([]);
    expect(w.steps).toEqual([]);
  });
});
