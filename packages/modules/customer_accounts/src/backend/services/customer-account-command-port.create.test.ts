/**
 * `CustomerAccountCommandPort.create` (`specs/176-command-hooks-outbox/` T003,
 * FR-004; until 0.114.0 also `CustomerAccountMemberWritePort.create`): it runs
 * the one `customer_account.create` Command through the bus, so the creation
 * has one implementation and the bus writes its one audit entry (Principle
 * XIII).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { CommandBus, type Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { CustomerAccountCommandService } from './customer-account-command-port.js';

/** The aggregate port over a bus alone: what a member write needs, nothing else wired. */
function memberCommands(
  em: unknown,
  commandBus: CommandBus,
  membership: Pick<PersonalOrganizationProvisionApi, 'assertMembershipAllowedWithin'> = {
    assertMembershipAllowedWithin: async () => undefined,
  },
): CustomerAccountCommandService {
  const unwired = (what: string) => (): never => {
    throw new Error(`test: ${what} is not wired`);
  };
  return new CustomerAccountCommandService({
    commandBus,
    emFactory: () => em as never,
    twoFactorEnrolments: async () => new Set<string>(),
    roles: { findRole: unwired('the role lookup'), predefinedRoleId: unwired('the role lookup') },
    isPersonal: unwired('the personal-Organization check'),
    personalOrganizations: { provisionFor: unwired('the personal-Organization provisioning'), ...membership },
    sessions: { destroyAllForCustomer: unwired('the session store') },
    afterCommit: unwired('the after-commit scope'),
  });
}

const ORG = randomUUID();
const ROLE = randomUUID();

function recorder() {
  const entries: RecordAuditInput[] = [];
  return {
    entries,
    audit: {
      recordWithin: (_em: unknown, input: RecordAuditInput) => {
        entries.push(input);
        return input as never;
      },
      record: async (input: RecordAuditInput) => {
        entries.push(input);
        return input as never;
      },
    },
  };
}

function fakeEm() {
  const rows: object[] = [];
  const em = {
    create: <T extends object>(entity: new () => T, data: Partial<T>): T => Object.assign(new entity(), data),
    findOne: async () => null,
    persist: (row: object) => ({
      flush: async () => {
        rows.push(row);
      },
    }),
    transactional: async <T>(fn: (inner: unknown) => Promise<T>): Promise<T> => fn(em),
    fork: () => em,
  };
  return { em, rows };
}

const INPUT = {
  organizationId: ORG,
  email: 'ada@example.test',
  password: 'correct horse battery staple',
  firstName: 'Ada',
  lastName: 'Lovelace',
  organizationRoleId: ROLE,
};

const asSystem = <T>(fn: () => Promise<T>): Promise<T> =>
  withSystemScope('customer_accounts unit test: the account create', fn);

describe('CustomerAccountCommandService.create — runs the Command (176 T003)', () => {
  it('runs customer_account.create through the bus, which writes its one entry', async () => {
    const { em, rows } = fakeEm();
    const viaBus = recorder();
    const bus = new CommandBus({ em } as never, viaBus.audit as never, {
      run: async <T>(fn: () => Promise<T>) => fn(),
      emit: vi.fn(),
    } as never);
    const run = vi.spyOn(bus, 'run');
    const service = memberCommands(em, bus);

    const record = await asSystem(() => service.create(INPUT));

    expect(run).toHaveBeenCalledTimes(1);
    const command = run.mock.calls[0]![0] as Command<unknown>;
    expect(command).toMatchObject({ action: 'customer_account.create', objectType: 'customer_account', objectId: record.id });
    expect(viaBus.entries.map((entry) => entry.action)).toEqual(['customer_account.create']);
    expect(rows).toHaveLength(1);
    expect(record).toMatchObject({ organizationId: ORG, organizationRoleId: ROLE, email: INPUT.email });
  });
});

/**
 * Issue #2146 — a personal Organization belongs to the person it was made for
 * (#1407). The rule is `organizations`' and `customer_account.create` asks it
 * through the co-transactional seam (`PersonalOrganizationProvisionApi
 * .assertMembershipAllowedWithin`) on its own `em`, so the port's `create` and
 * every other way of running the Command are refused with nothing written.
 */
describe('CustomerAccountCommandService.create — a personal Organization takes no other customer (#2146)', () => {
  const bus = (em: unknown, audit: ReturnType<typeof recorder>['audit']) =>
    new CommandBus({ em } as never, audit as never, { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() } as never);

  it('refuses inside the Command when organizations refuses the membership: nothing written or audited', async () => {
    const { em, rows } = fakeEm();
    const viaBus = recorder();
    const asked: Array<[string, string]> = [];
    const service = memberCommands(em, bus(em, viaBus.audit), {
      assertMembershipAllowedWithin: async (_em, organizationId, customerAccountId) => {
        asked.push([organizationId, customerAccountId]);
        throw new HttpError(422, ERROR_CODES.ORGANIZATION_PERSONAL, 'refused', {
          code: 'assign_member',
          organizationId,
          organizationName: 'Ada Lovelace',
        });
      },
    });

    await expect(asSystem(() => service.create(INPUT))).rejects.toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.ORGANIZATION_PERSONAL,
      details: { code: 'assign_member', organizationId: ORG },
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]![0]).toBe(ORG);
    expect(rows).toEqual([]);
    expect(viaBus.entries).toEqual([]);
  });

  it('asks on the Command’s em, for the target and the id the new account is written with', async () => {
    const { em } = fakeEm();
    const asked: Array<[unknown, string, string]> = [];
    const service = memberCommands(em, bus(em, recorder().audit), {
      assertMembershipAllowedWithin: async (within, organizationId, customerAccountId) => {
        asked.push([within, organizationId, customerAccountId]);
      },
    });

    const record = await asSystem(() => service.create(INPUT));

    expect(asked).toEqual([[em, ORG, record.id]]);
  });
});

/**
 * `specs/189-command-middleware/` D-296.15 — the claim left
 * `CustomerAccountCreateInput` for `options.buyerSelfService`. A caller that
 * still carries it in the input (built from a spread, so the type no longer
 * catches it) is refused `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND` before
 * anything is hashed, built, written or audited, whatever the value.
 */
describe('CustomerAccountCommandService.create — a claim in the input is refused (189 D-296.15)', () => {
  it.each([true, false, 'yes'])('refuses an input carrying buyerSelfService: %s, with nothing written or audited', async (value) => {
    const { em, rows } = fakeEm();
    const viaBus = recorder();
    const bus = new CommandBus({ em } as never, viaBus.audit as never, {
      run: async <T>(fn: () => Promise<T>) => fn(),
      emit: vi.fn(),
    } as never);
    const run = vi.spyOn(bus, 'run');
    const service = memberCommands(em, bus);
    const legacy = { buyerSelfService: value };
    const input = { ...INPUT, ...legacy };

    await expect(asSystem(() => service.create(input))).rejects.toMatchObject({
      statusCode: 500,
      code: ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND,
    });
    expect(run).not.toHaveBeenCalled();
    expect(rows).toEqual([]);
    expect(viaBus.entries).toEqual([]);
  });
});
