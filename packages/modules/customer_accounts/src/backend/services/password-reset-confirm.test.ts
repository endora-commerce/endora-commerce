import { describe, expect, it } from 'vitest';
import type { AuthSessionPort } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { hashPassword, verifyPassword, type RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { PasswordResetToken } from '../entities/password-reset-token.entity.js';
import { CUSTOMER_ACCOUNT_AUDIT_KEYS } from './customer-account-audit-state.js';
import { PasswordResetService } from './password-reset-service.js';
import { hashResetToken, resetRecipientProof } from './reset-token.js';

/**
 * Issue #2474 — redeeming a password-reset token is the
 * `customer_account.password_reset` Command. The token is checked and the new
 * password hashed before the Command's transaction opens; the Command writes the
 * hash, stamps `passwordSetAt`, consumes the token and retires the account's
 * other outstanding tokens on its transaction, and the Command Bus writes its
 * one audit entry there. The service writes no entry by hand. Every session and
 * pending login of the account is ended after the commit, as before.
 *
 * A token that is unknown, consumed or expired, or whose account is gone, is
 * refused with 400 before any transaction opens: nothing is written and no
 * entry is recorded, as before.
 *
 * The entry names the account and the path (`via: 'reset_token'`), never the
 * e-mail address, the token, its hash, a password or a password hash
 * (`specs/conventions/audit-state.md`).
 */

const ACCOUNT_ID = '00000000-0000-4000-8000-000000247411';
const EMAIL = 's2474-reset-confirm@example.test';
const PREVIOUS = 'S2474-previous-password';
const NEXT = 'S2474-reset-next-password';
const RAW_TOKEN = 's2474-raw-reset-token-value';
const OTHER_RAW_TOKEN = 's2474-other-raw-reset-token';

type Row = Record<string, unknown>;

function matches(row: object, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => ((row as Row)[key] ?? null) === value);
}

async function world(options: { token?: 'valid' | 'consumed' | 'expired' | 'unknown'; accountGone?: boolean } = {}) {
  const account = Object.assign(new CustomerAccount(), {
    id: ACCOUNT_ID,
    email: EMAIL,
    passwordHash: await hashPassword(PREVIOUS),
    passwordSetAt: null,
    organizationId: '00000000-0000-4000-8000-000000247412',
    deletedAt: null,
    blockedAt: null,
  });
  const kind = options.token ?? 'valid';
  const token = Object.assign(new PasswordResetToken(), {
    id: '00000000-0000-4000-8000-000000247413',
    customerAccountId: ACCOUNT_ID,
    tokenHash: hashResetToken(kind === 'unknown' ? 'some-other-token' : RAW_TOKEN),
    consumedAt: kind === 'consumed' ? new Date(Date.now() - 60_000) : null,
    expiresAt: new Date(Date.now() + (kind === 'expired' ? -60_000 : 3_600_000)),
  });
  // An older token of the same account, still outstanding: the reset retires it.
  const other = Object.assign(new PasswordResetToken(), {
    id: '00000000-0000-4000-8000-000000247414',
    customerAccountId: ACCOUNT_ID,
    tokenHash: hashResetToken(OTHER_RAW_TOKEN),
    consumedAt: null,
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  const accounts = options.accountGone ? [] : [account];
  const tokens = [token, other];
  const steps: string[] = [];
  let transactionOpen = false;
  /** Runs once, as the Command's transaction opens — a concurrent redemption, say. */
  let onBegin: (() => void) | undefined;
  const em = {
    findOne: async (entity: unknown, where: Row) => {
      if (entity === CustomerAccount) return accounts.find((row) => matches(row, where)) ?? null;
      if (entity === PasswordResetToken) return tokens.find((row) => matches(row, where)) ?? null;
      throw new Error('test: only the account and its reset tokens are read');
    },
    find: async (entity: unknown, where: Row) => {
      if (entity !== PasswordResetToken) throw new Error('test: only reset tokens are listed');
      steps.push(transactionOpen ? 'retire-in-transaction' : 'retire-outside');
      return tokens.filter((row) => matches(row, where));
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
      onBegin?.();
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
    destroyAllForCustomer: async (id: string) => {
      steps.push('withdraw');
      withdrawn.push(id);
    },
  } as unknown as AuthSessionPort;
  const service = new PasswordResetService(
    () => em as never,
    sessions,
    // The audit port stays composed for the throttled-request entry; the
    // confirmation must not write through it.
    audit as never,
    undefined,
    undefined,
    commandBus,
  );
  return {
    account,
    token,
    other,
    entries,
    steps,
    withdrawn,
    service,
    beforeCommand: (fn: () => void) => {
      onBegin = fn;
    },
  };
}

/** The confirmation route identifies nobody: the request runs in a system context. */
const asAnonymousRequest = <T>(fn: () => Promise<T>) =>
  withSystemScope('test: an anonymous request redeems a reset token', fn);

describe('passwordResetService.confirmReset — the customer_account.password_reset Command (#2474)', () => {
  it('writes the hash, the stamp and the consumed tokens on the Command, with one entry from the bus', async () => {
    const w = await world();

    await asAnonymousRequest(() => w.service.confirmReset(RAW_TOKEN, NEXT));

    expect(await verifyPassword(w.account.passwordHash, NEXT)).toBe(true);
    expect(w.account.passwordSetAt).toBeInstanceOf(Date);
    expect(w.token.consumedAt).toBeInstanceOf(Date);
    expect(w.other.consumedAt).toBeInstanceOf(Date);
    expect(w.entries).toHaveLength(1);
    expect(w.entries[0]).toMatchObject({
      action: 'customer_account.password_reset',
      objectType: 'customer_account',
      objectId: ACCOUNT_ID,
      actorAdminUserId: null,
      actorCustomerAccountId: null,
      impersonatedCustomerAccountId: null,
      ipAddress: null,
      userAgent: null,
      stateBefore: null,
      stateAfter: { via: 'reset_token' },
    });
    // The writes and the entry commit together, and the sessions end after the commit.
    expect(w.steps).toEqual(['begin', 'retire-in-transaction', 'flush-in-transaction', 'end', 'withdraw']);
    expect(w.withdrawn).toEqual([ACCOUNT_ID]);
  });

  it.each([
    ['the address the link was sent to', EMAIL, EMAIL],
    ['none for a token that names no address', null, null],
  ])('answers what the link proved: %s', async (_label, sentTo, provenEmail) => {
    const w = await world();
    w.token.recipientProof = sentTo === null ? null : resetRecipientProof(RAW_TOKEN, sentTo);
    expect(await asAnonymousRequest(() => w.service.redeemReset(RAW_TOKEN, NEXT))).toEqual({
      customerAccountId: ACCOUNT_ID,
      provenEmail,
    });
    expect(await verifyPassword(w.account.passwordHash, NEXT)).toBe(true);
  });

  it('refuses a link sent to an address the account no longer has, writing and ending nothing', async () => {
    const w = await world();
    const previousHash = w.account.passwordHash;
    w.token.recipientProof = resetRecipientProof(RAW_TOKEN, 's3174-earlier@example.test');
    await expect(asAnonymousRequest(() => w.service.redeemReset(RAW_TOKEN, NEXT))).rejects.toMatchObject({
      statusCode: 400,
      code: 'TOKEN_INVALID_OR_EXPIRED',
    });
    expect(w.account.passwordHash).toBe(previousHash);
    expect(w.steps).toEqual([]);
  });

  it('refuses the link when the address changes after the check', async () => {
    const w = await world();
    const previousHash = w.account.passwordHash;
    w.beforeCommand(() => {
      w.account.email = 's3174-new@example.test';
    });
    await expect(asAnonymousRequest(() => w.service.redeemReset(RAW_TOKEN, NEXT))).rejects.toMatchObject({
      statusCode: 400,
      code: 'TOKEN_INVALID_OR_EXPIRED',
    });
    expect(w.account.passwordHash).toBe(previousHash);
    expect(w.entries).toEqual([]);
    expect(w.withdrawn).toEqual([]);
  });

  it('records no e-mail, token, token hash, password or hash, and only keys the module allows', async () => {
    const w = await world();
    const previousHash = w.account.passwordHash;

    await asAnonymousRequest(() => w.service.confirmReset(RAW_TOKEN, NEXT));

    expectNoAuditValues(w.entries, [
      EMAIL,
      RAW_TOKEN,
      hashResetToken(RAW_TOKEN),
      OTHER_RAW_TOKEN,
      hashResetToken(OTHER_RAW_TOKEN),
      PREVIOUS,
      NEXT,
      previousHash,
      w.account.passwordHash,
      'argon2',
    ]);
    const keys = w.entries.flatMap((e) => [...Object.keys(e.stateBefore ?? {}), ...Object.keys(e.stateAfter ?? {})]);
    expect(keys.filter((key) => !CUSTOMER_ACCOUNT_AUDIT_KEYS.has(key))).toEqual([]);
  });

  it.each([
    ['an unknown token', { token: 'unknown' as const }],
    ['a consumed token', { token: 'consumed' as const }],
    ['an expired token', { token: 'expired' as const }],
    ['a token whose account is gone', { accountGone: true }],
  ])('refuses %s with 400 before any transaction opens, writing and ending nothing', async (_label, options) => {
    const w = await world(options);
    const previousHash = w.account.passwordHash;

    await expect(asAnonymousRequest(() => w.service.confirmReset(RAW_TOKEN, NEXT))).rejects.toMatchObject({
      statusCode: 400,
      code: 'TOKEN_INVALID_OR_EXPIRED',
    });

    expect(w.account.passwordHash).toBe(previousHash);
    expect(w.other.consumedAt).toBeNull();
    expect(w.entries).toEqual([]);
    expect(w.steps).toEqual([]);
    expect(w.withdrawn).toEqual([]);
  });

  it('refuses a token another redemption consumed after the check, recording and ending nothing', async () => {
    const w = await world();
    const previousHash = w.account.passwordHash;
    w.beforeCommand(() => {
      w.token.consumedAt = new Date();
    });

    await expect(asAnonymousRequest(() => w.service.confirmReset(RAW_TOKEN, NEXT))).rejects.toMatchObject({
      statusCode: 400,
      code: 'TOKEN_INVALID_OR_EXPIRED',
    });

    expect(w.account.passwordHash).toBe(previousHash);
    expect(w.account.passwordSetAt).toBeNull();
    expect(w.entries).toEqual([]);
    expect(w.withdrawn).toEqual([]);
  });
});
