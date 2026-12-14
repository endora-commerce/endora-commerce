/**
 * Issue #2474 — an operator's password-reset request for one customer account
 * (`customers`' `POST /api/v1/admin/customers/:id/password-reset`) is the
 * `customer_account.password_reset_requested` Command, reached through
 * `passwordResetService.issueResetTokenForAccount(customerAccountId)`.
 *
 * Run through the **real** `CommandBus` with a recording audit port, so what is
 * asserted is the entry the bus writes:
 *
 * - exactly one entry, naming the acting operator from the TenantContext, with
 *   the row shape the route wrote by hand before (`stateBefore` and `stateAfter`
 *   both `null` — the token never reaches the audit log);
 * - the token is minted on the Command's own transaction, the one the entry is
 *   recorded in;
 * - the request is counted in the customer authentication throttle exactly as
 *   `requestReset` counts it — factor `password_reset`, the account's folded
 *   address, never "successful" — and a refusal mints nothing and records
 *   nothing.
 */
import { describe, expect, it, vi } from 'vitest';
import type {
  AuthSessionPort,
  CustomerAuthenticationAttempt,
  CustomerAuthenticationCheckResult,
  CustomerAuthenticationThrottlePort,
} from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { PasswordResetToken } from '../entities/password-reset-token.entity.js';
import { PasswordResetService } from './password-reset-service.js';

const OPERATOR = '00000000-0000-4000-8000-0000000024a1';
const ACCOUNT_ID = '00000000-0000-4000-8000-0000000024a2';

type Row = Record<string, unknown>;

/** One EntityManager: the factory's reads, or — as `tx` — the Command's transaction. */
class FakeEm {
  readonly created: Row[] = [];
  flushes = 0;

  constructor(
    readonly name: string,
    private readonly accounts: Row[],
    readonly outstanding: Array<{ consumedAt: Date | null }>,
    private readonly tx?: FakeEm,
  ) {}

  async findOne(entity: unknown, where: Row): Promise<Row | null> {
    if (entity !== CustomerAccount) throw new Error(`unexpected entity on ${this.name}`);
    return (
      this.accounts.find((row) => Object.entries(where).every(([key, value]) => (row[key] ?? null) === value)) ?? null
    );
  }

  async find(entity: unknown): Promise<Array<{ consumedAt: Date | null }>> {
    if (entity !== PasswordResetToken) throw new Error(`unexpected entity on ${this.name}`);
    return this.outstanding.filter((token) => token.consumedAt === null);
  }

  create(_entity: unknown, data: Row): Row {
    this.created.push(data);
    return data;
  }

  persist(): this {
    return this;
  }

  async flush(): Promise<void> {
    this.flushes += 1;
  }

  async transactional<T>(fn: (em: FakeEm) => Promise<T>): Promise<T> {
    return fn(this.tx ?? this);
  }

  fork(): this {
    return this;
  }
}

function recordingThrottle(refusal?: Error): {
  throttle: CustomerAuthenticationThrottlePort;
  attempts: CustomerAuthenticationAttempt[];
  results: CustomerAuthenticationCheckResult[];
} {
  const attempts: CustomerAuthenticationAttempt[] = [];
  const results: CustomerAuthenticationCheckResult[] = [];
  return {
    attempts,
    results,
    throttle: {
      verify: async (attempt, check) => {
        attempts.push(attempt);
        if (refusal) throw refusal;
        const result = await check();
        results.push(result);
        return result.ok;
      },
      issueKnownDevice: async () => null,
    },
  };
}

const sessions = {} as AuthSessionPort;

function harness(options: { account?: Row | null; refusal?: Error } = {}) {
  const account =
    options.account === undefined
      ? { id: ACCOUNT_ID, email: 'buyer-2474@example.test', deletedAt: null }
      : options.account;
  const accounts = account === null ? [] : [account];
  const outstanding = [{ consumedAt: null as Date | null }, { consumedAt: null as Date | null }];
  const tx = new FakeEm('tx', accounts, outstanding);
  const em = new FakeEm('bus', accounts, outstanding, tx);
  const reads = new FakeEm('factory', accounts, outstanding);
  const entries: Array<{ em: unknown; input: RecordAuditInput }> = [];
  const audit = {
    recordWithin: (on: unknown, input: RecordAuditInput) => {
      entries.push({ em: on, input: structuredClone(input) });
      return input as never;
    },
    record: async (input: RecordAuditInput) => {
      entries.push({ em: null, input: structuredClone(input) });
      return input as never;
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const commandBus = new CommandBus({ em } as never, audit as never, events as never);
  const t = recordingThrottle(options.refusal);
  const service = new PasswordResetService(
    () => reads as never,
    sessions,
    audit as never,
    undefined,
    t.throttle,
    commandBus,
  );
  return { service, tx, reads, entries, outstanding, ...t };
}

/** The new port method, read through a narrow type until the service declares it. */
function byAccount(service: PasswordResetService): {
  issueResetTokenForAccount(customerAccountId: string): Promise<{ rawToken: string | null }>;
} {
  return service as unknown as {
    issueResetTokenForAccount(customerAccountId: string): Promise<{ rawToken: string | null }>;
  };
}

function asOperator<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(OPERATOR, 'customer_accounts password reset by account test', fn);
}

describe('customer_account.password_reset_requested — by account id (#2474)', () => {
  it('mints one token on the Command transaction and writes exactly one entry, naming the operator', async () => {
    const h = harness();

    const { rawToken } = await asOperator(() => byAccount(h.service).issueResetTokenForAccount(ACCOUNT_ID));

    expect(rawToken).toEqual(expect.any(String));
    expect(h.tx.created).toEqual([expect.objectContaining({ customerAccountId: ACCOUNT_ID })]);
    expect(h.reads.created, 'nothing is written outside the Command').toEqual([]);
    expect(h.outstanding.every((token) => token.consumedAt instanceof Date)).toBe(true);

    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]!.em, 'the entry is recorded in the write’s transaction').toBe(h.tx);
    expect(h.entries[0]!.input).toMatchObject({
      action: 'customer_account.password_reset_requested',
      objectType: 'customer_account',
      objectId: ACCOUNT_ID,
      actorAdminUserId: OPERATOR,
      stateBefore: null,
      stateAfter: null,
    });
    expect(JSON.stringify(h.entries[0]!.input)).not.toContain(rawToken!);
  });

  it('counts the request in the reset throttle exactly as requestReset does', async () => {
    const h = harness({ account: { id: ACCOUNT_ID, email: 'buyer-2474@example.test', deletedAt: null } });

    await asOperator(() => byAccount(h.service).issueResetTokenForAccount(ACCOUNT_ID));

    expect(h.attempts).toEqual([{ factor: 'password_reset', account: 'buyer-2474@example.test' }]);
    expect(h.results).toEqual([{ ok: false, customerAccountId: ACCOUNT_ID }]);
  });

  it('mints nothing and records nothing while the throttle refuses', async () => {
    const refusal = new Error('throttled');
    const h = harness({ refusal });

    await expect(asOperator(() => byAccount(h.service).issueResetTokenForAccount(ACCOUNT_ID))).rejects.toBe(refusal);

    expect(h.tx.created).toEqual([]);
    expect(h.reads.created).toEqual([]);
    expect(h.entries).toEqual([]);
  });

  it('mints nothing, records nothing and counts nothing for an id no live account has', async () => {
    const h = harness({ account: null });

    await expect(
      asOperator(() => byAccount(h.service).issueResetTokenForAccount(ACCOUNT_ID)),
    ).resolves.toEqual({ rawToken: null });

    expect(h.tx.created).toEqual([]);
    expect(h.entries).toEqual([]);
    expect(h.attempts).toEqual([]);
  });
});
