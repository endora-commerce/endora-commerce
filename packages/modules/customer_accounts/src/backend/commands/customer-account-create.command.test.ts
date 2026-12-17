/**
 * `customer_account.create` (`specs/176-command-hooks-outbox/` T002; FR-002,
 * FR-004, FR-005; `contracts/registration-command.md`).
 *
 * The account creation is one Command with one implementation: it runs
 * top-level, through the member write port, and as the child of a registration
 * through `ctx.run`, on the parent's transactional `em`. The password is hashed
 * when the creation is prepared, never inside the Command's run. The Command
 * refuses an e-mail already registered with `409 EMAIL_ALREADY_REGISTERED`,
 * from its pre-check and from the unique index, and its audit state names the
 * fields it wrote — never the e-mail, the names, a custom-field value or the
 * Organization (`specs/conventions/audit-state.md`, D-288).
 */
import { AssertionError } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { UniqueConstraintViolationException } from '@mikro-orm/core';
import { describe, expect, it, vi } from 'vitest';
import {
  ERROR_CODES,
  type CustomerAccountCreateCommand,
  type CustomerAccountRecord,
} from '@endora-commerce/contracts';
import { CommandBus, type Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { CUSTOMER_ACCOUNT_AUDIT_KEYS } from '../services/customer-account-audit-state.js';
import { createCustomerAccountMemberCommandPort, toCustomerAccountRecord } from '../services/customer-account-ports.js';
import { prepareCustomerAccountCreate } from './customer-account-create.command.js';

// The platform's Command and the contract's structural twin are assignable both
// ways, so a caller in another module hands the port's Command to the bus
// unchanged (`tsc` holds these two lines; there is nothing to run).
const toContract = (command: Command<CustomerAccountRecord>): CustomerAccountCreateCommand => command;
const toPlatform = (command: CustomerAccountCreateCommand): Command<CustomerAccountRecord> => command;
void toContract;
void toPlatform;

const ORG = randomUUID();
const ROLE = randomUUID();
const S = {
  email: 's176@example.test',
  firstName: 'S176-FIRST',
  lastName: 'S176-LAST',
  customField: 'S176-CF',
} as const;
const SENTINELS = [...Object.values(S), ORG];

type Row = Record<string, unknown>;

/** Enough of MikroORM's EntityManager for this write. */
class FakeEm {
  readonly rows: Row[] = [];
  failNextFlushWith: Error | null = null;
  transactions = 0;

  create<T extends object>(entity: new () => T, data: Partial<T>): T {
    return Object.assign(new entity(), data);
  }

  async findOne(_entity: unknown, where: Row): Promise<Row | null> {
    return this.rows.find((row) => Object.entries(where).every(([k, v]) => row[k] === v)) ?? null;
  }

  persist(row: Row) {
    return {
      flush: async (): Promise<void> => {
        if (this.failNextFlushWith) {
          const err = this.failNextFlushWith;
          this.failNextFlushWith = null;
          throw err;
        }
        this.rows.push(row);
      },
    };
  }

  async transactional<T>(fn: (em: FakeEm) => Promise<T>): Promise<T> {
    this.transactions += 1;
    return fn(this);
  }

  fork(): this {
    return this;
  }
}

function harness() {
  const em = new FakeEm();
  const entries: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const commandBus = new CommandBus({ em } as never, audit as never, events as never);
  return { em, entries, commandBus };
}

const asSystem = <T>(fn: () => Promise<T>): Promise<T> =>
  withSystemScope('customer_accounts unit test: customer_account.create', fn);

/**
 * A brand-new account holds no second factor. Issue #2146 — `organizations`'
 * single-owner rule of a personal Organization, asked on the Command's own
 * `em`; it allows every target here unless a test says otherwise.
 */
const ALLOW = { assertMembershipAllowedWithin: async () => undefined };
const DEPS = {
  toRecord: (account: CustomerAccount) => toCustomerAccountRecord(account, false),
  personalMembership: () => ALLOW,
};

const INPUT = {
  email: S.email,
  password: 'correct horse battery staple',
  firstName: S.firstName,
  lastName: S.lastName,
  customFieldValues: { phone: S.customField },
};

function expectNoValues(entries: readonly RecordAuditInput[]): void {
  if (entries.length === 0) throw new AssertionError({ message: 'no audit entry to inspect' });
  const text = JSON.stringify(entries.map((entry) => [entry.stateBefore, entry.stateAfter])).toLowerCase();
  for (const sentinel of SENTINELS) expect(text, String(sentinel)).not.toContain(String(sentinel).toLowerCase());
}

describe('customer_account.create — one Command (176 T002)', () => {
  it('runs top-level: one entry naming the fields, against the account it created', async () => {
    const h = harness();
    const prepared = await prepareCustomerAccountCreate(INPUT, DEPS);

    const record = await asSystem(() =>
      h.commandBus.run(prepared.command({ organizationId: ORG, organizationRoleId: ROLE })),
    );

    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'customer_account.create',
      objectType: 'customer_account',
      objectId: record.id,
      stateBefore: null,
      stateAfter: {
        changedFields: ['email', 'firstName', 'lastName', 'organizationId', 'organizationRoleId'],
        organizationRoleId: ROLE,
        emailVerified: false,
      },
    });
    expect(record).toMatchObject({ email: S.email, organizationId: ORG, customFieldValues: { phone: S.customField } });
    expectNoValues(h.entries);
    for (const key of Object.keys(h.entries[0]!.stateAfter ?? {})) {
      expect(CUSTOMER_ACCOUNT_AUDIT_KEYS.has(key), key).toBe(true);
    }
  });

  // Issue #2470 (option A) — the entry names the custom fields the account was
  // created with, by key only, so the admin member add needs no second entry of
  // its own to say so.
  it('names the custom-field keys it was created with, never their values', async () => {
    const h = harness();
    const prepared = await prepareCustomerAccountCreate(
      { ...INPUT, customFieldValues: { phone: S.customField, badge: `${S.customField}-2` } },
      DEPS,
    );

    await asSystem(() => h.commandBus.run(prepared.command({ organizationId: ORG, organizationRoleId: ROLE })));

    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]!.stateAfter).toEqual({
      changedFields: ['email', 'firstName', 'lastName', 'organizationId', 'organizationRoleId'],
      changedCustomFields: ['badge', 'phone'],
      organizationRoleId: ROLE,
      emailVerified: false,
    });
    expectNoValues(h.entries);
  });

  it('adds no custom-field key to the entry of an account created without custom fields', async () => {
    for (const customFieldValues of [undefined, {}]) {
      const h = harness();
      const { customFieldValues: _omitted, ...rest } = INPUT;
      const prepared = await prepareCustomerAccountCreate(
        customFieldValues === undefined ? rest : { ...rest, customFieldValues },
        DEPS,
      );

      await asSystem(() => h.commandBus.run(prepared.command({ organizationId: ORG, organizationRoleId: ROLE })));

      expect(h.entries).toHaveLength(1);
      expect(h.entries[0]!.stateAfter).toEqual({
        changedFields: ['email', 'firstName', 'lastName', 'organizationId', 'organizationRoleId'],
        organizationRoleId: ROLE,
        emailVerified: false,
      });
    }
  });

  it('hashes when prepared, never inside the run', async () => {
    const h = harness();
    const steps: string[] = [];
    const hash = vi.fn(async (password: string) => {
      steps.push('hash');
      return `hashed:${password}`;
    });
    const prepared = await prepareCustomerAccountCreate(INPUT, { ...DEPS, hash });
    steps.push('prepared');
    const command = prepared.command({ organizationId: ORG, organizationRoleId: ROLE });
    await asSystem(() => h.commandBus.run(command));

    expect(steps).toEqual(['hash', 'prepared']);
    expect(hash).toHaveBeenCalledTimes(1);
    expect(h.em.rows[0]!['passwordHash']).toBe(`hashed:${INPUT.password}`);
  });

  // Issue #2023 — the federated sign-in's account is written by this Command as
  // `customer_account.register_social`'s child: no password was ever chosen
  // for it, so none is on record (issue #222). Every other caller's account
  // has the password its holder or an operator typed.
  it('records a password as set unless the preparation says none was chosen', async () => {
    const h = harness();
    const typed = await prepareCustomerAccountCreate(INPUT, DEPS);
    const unchosen = await prepareCustomerAccountCreate(
      { ...INPUT, email: 'unchosen@example.test' },
      DEPS,
      { passwordChosen: false },
    );

    await asSystem(() => h.commandBus.run(typed.command({ organizationId: ORG, organizationRoleId: ROLE })));
    await asSystem(() => h.commandBus.run(unchosen.command({ organizationId: ORG, organizationRoleId: ROLE })));

    expect(h.em.rows[0]!['passwordSetAt']).toBeInstanceOf(Date);
    expect(h.em.rows[1]!['passwordSetAt']).toBeNull();
  });

  it('refuses a registered e-mail from its pre-check: 409, no row, no entry', async () => {
    const h = harness();
    h.em.rows.push({ id: randomUUID(), email: S.email });
    const prepared = await prepareCustomerAccountCreate({ ...INPUT, email: S.email.toUpperCase() }, DEPS);

    await expect(
      asSystem(() => h.commandBus.run(prepared.command({ organizationId: ORG, organizationRoleId: ROLE }))),
    ).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.EMAIL_ALREADY_REGISTERED });
    expect(h.em.rows).toHaveLength(1);
    expect(h.entries).toEqual([]);
  });

  it('refuses a racing e-mail from the unique index: 409, no entry', async () => {
    const h = harness();
    h.em.failNextFlushWith = new UniqueConstraintViolationException(new Error('duplicate key value'));
    const prepared = await prepareCustomerAccountCreate(INPUT, DEPS);

    await expect(
      asSystem(() => h.commandBus.run(prepared.command({ organizationId: ORG, organizationRoleId: ROLE }))),
    ).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.EMAIL_ALREADY_REGISTERED });
    expect(h.entries).toEqual([]);
  });

  it('runs as a child through ctx.run, on the parent transaction and its em', async () => {
    const h = harness();
    const prepared = await prepareCustomerAccountCreate(INPUT, DEPS);
    let parentEm: unknown;
    const parent: Command<CustomerAccountRecord> = {
      action: 'test.parent',
      objectType: 'organization',
      objectId: ORG,
      run: async (ctx) => {
        parentEm = ctx.em;
        const account = await ctx.run!(prepared.command({ organizationId: ORG, organizationRoleId: ROLE }));
        return { result: account, after: { changedFields: [] } };
      },
    };

    const record = await asSystem(() => h.commandBus.run(parent));

    expect(parentEm).toBe(h.em);
    expect(h.em.transactions).toBe(1);
    expect(h.em.rows.map((row) => row['id'])).toEqual([record.id]);
    expect(h.entries.map((entry) => entry.action)).toEqual(['customer_account.create', 'test.parent']);
  });

  it('is what the published port prepares', async () => {
    const h = harness();
    const port = createCustomerAccountMemberCommandPort({ personalMembership: () => ALLOW });
    const prepared = await port.prepareCreate(INPUT);

    const record = await asSystem(() =>
      h.commandBus.run(prepared.command({ organizationId: ORG, organizationRoleId: ROLE })),
    );

    expect(record.organizationId).toBe(ORG);
    expect(h.entries.map((entry) => entry.action)).toEqual(['customer_account.create']);
    expect(h.em.rows[0]).toBeInstanceOf(CustomerAccount);
  });

  it('pre-assigns the account id when prepared, so a caller can name the account before it is written (191 T044, R-10)', async () => {
    const h = harness();
    const prepared = await prepareCustomerAccountCreate(INPUT, DEPS);
    const command = prepared.command({ organizationId: ORG, organizationRoleId: ROLE });

    expect(prepared.customerAccountId).toMatch(/^[0-9a-f-]{36}$/);
    expect(command.objectId).toBe(prepared.customerAccountId);
    const record = await asSystem(() => h.commandBus.run(command));
    expect(record.id).toBe(prepared.customerAccountId);
    expect(h.entries[0]?.objectId).toBe(prepared.customerAccountId);
    expect((await prepareCustomerAccountCreate(INPUT, DEPS)).customerAccountId).not.toBe(prepared.customerAccountId);
  });
});

/**
 * Issue #2146 — a personal Organization belongs to the customer it was made
 * for (#1407). The rule is `organizations`'
 * (`PersonalOrganizationProvisionApi.assertMembershipAllowedWithin`) and the
 * Command asks it first, on its own `em` — the caller's transaction when it runs
 * as a child — so `prepareCreate(...).command(...)` cannot be run past it,
 * top-level or nested, and an Organization written earlier in the same
 * transaction is seen.
 */
describe('customer_account.create — a personal Organization takes no other customer (#2146)', () => {
  it('asks the seam with its own em, the target and the prepared id, before it reads or writes anything', async () => {
    const h = harness();
    const steps: string[] = [];
    const findOne = h.em.findOne.bind(h.em);
    h.em.findOne = async (entity, where) => {
      steps.push('findOne');
      return findOne(entity, where);
    };
    const asked: Array<[unknown, string, string]> = [];
    const prepared = await prepareCustomerAccountCreate(INPUT, {
      ...DEPS,
      personalMembership: () => ({
        assertMembershipAllowedWithin: async (em: unknown, organizationId: string, customerAccountId: string) => {
          steps.push('asked');
          asked.push([em, organizationId, customerAccountId]);
        },
      }),
    });

    await asSystem(() => h.commandBus.run(prepared.command({ organizationId: ORG, organizationRoleId: ROLE })));

    expect(asked).toEqual([[h.em, ORG, prepared.customerAccountId]]);
    expect(steps[0]).toBe('asked');
    expect(steps).toContain('findOne');
  });

  it('writes nothing and records nothing when the seam refuses', async () => {
    const h = harness();
    const prepared = await prepareCustomerAccountCreate(INPUT, {
      ...DEPS,
      personalMembership: () => ({
        assertMembershipAllowedWithin: async (_em: unknown, organizationId: string) => {
          throw new HttpError(422, ERROR_CODES.ORGANIZATION_PERSONAL, 'refused', {
            code: 'assign_member',
            organizationId,
            organizationName: 'Ada Lovelace',
          });
        },
      }),
    });

    await expect(
      asSystem(() => h.commandBus.run(prepared.command({ organizationId: ORG, organizationRoleId: ROLE }))),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.ORGANIZATION_PERSONAL,
      details: { code: 'assign_member', organizationId: ORG },
    });
    expect(h.em.rows).toEqual([]);
    expect(h.entries).toEqual([]);
  });
});
