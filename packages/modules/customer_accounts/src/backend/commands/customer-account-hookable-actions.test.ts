/**
 * `customer_accounts`' three hookable actions (`specs/193-admin-form-extensions/`
 * FR-110, FR-114, T002, T003; `contracts/hookable-writers.md` §1; the mechanism
 * is `specs/176-command-hooks-outbox/`, `contracts/command-hooks-api.md` §6).
 *
 * Each Command is held to its ref with `expectHookableCommand`, and each is run
 * through `customerAccountCommandPort` on a real `CommandBus` with a sealed
 * hook registry, so what is checked is what a hook author is handed: the
 * after-state record and the names of what changed in `beforeCommit`, and one
 * names-only outbox row per `afterCommit` handler (`specs/conventions/audit-state.md`
 * list 1). The port forwards the caller's `extensions`; a key no present hook
 * module claims is refused `422 COMMAND_EXTENSION_UNCLAIMED` before any write.
 *
 * And none of the three is reversible (176 R-20): a reversible Command's undo
 * restores its owner's captured state only, so a hook's co-transactional write
 * would be silently left behind. That is proved before the actions are
 * declared, per `hookable-writers.md` §4.1.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS as ACCOUNTS,
  type CustomerAccountCreateHookData,
  type CustomerAccountRecord,
  type CustomerAccountUpdateHookData,
} from '@endora-commerce/contracts';
import { CommandBus, type Command, type CommandHookEntry, type CommandOutcome } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import {
  expectHookableCommand,
  recordingCommandHooks,
  sealedBuyerSelfServiceGrants,
  sealedCommandHookRegistry,
} from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../manifest.js';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { CustomerAccountCommandService } from '../services/customer-account-command-port.js';
import { toCustomerAccountRecord } from '../services/customer-account-ports.js';
import { prepareCustomerAccountCreate } from './customer-account-create.command.js';
import { makeSetCustomerCustomFieldValuesCommand } from './customer-account-lifecycle.commands.js';
import { makeUpdateCustomerAccountProfileCommand } from './customer-account-profile.commands.js';
import { makeRegisterSocialCommand } from './customer-account-register-social.command.js';

const ADMIN = '00000000-0000-4000-8000-000001930a01';
const ORG = '00000000-0000-4000-8000-000001930a02';
const ROLE = '00000000-0000-4000-8000-000001930a03';
const PERSONAL_ORG = '00000000-0000-4000-8000-000020230a01';
const PERSONAL_ROLE = '00000000-0000-4000-8000-000020230a02';
const HOOK_MODULE = 'acme_erp';

/** Values an outbox row must never carry: an e-mail, a name, a custom-field value. */
const S = {
  email: 's193@example.test',
  emailNew: 's193-new@example.test',
  firstName: 'S193-FIRST',
  lastName: 'S193-LAST',
  customField: 'S193-CF',
  customFieldNew: 'S193-CF-NEW',
} as const;
const SENTINELS = Object.values(S);

type Row = Record<string, unknown>;

/** Enough of MikroORM's EntityManager for these writes, keyed by class name. */
class FakeEm {
  readonly tables = new Map<string, Row[]>();

  table(name: string): Row[] {
    let rows = this.tables.get(name);
    if (!rows) this.tables.set(name, (rows = []));
    return rows;
  }

  create<T extends object>(entity: new () => T, data: Partial<T>): T {
    return Object.assign(new entity(), data);
  }

  persist(row: object): this {
    const rows = this.table(row.constructor.name);
    if (!rows.includes(row as Row)) rows.push(row as Row);
    return this;
  }

  async findOne(entity: { name: string }, where: Row): Promise<Row | null> {
    return this.table(entity.name).find((row) => Object.entries(where).every(([k, v]) => (row[k] ?? null) === v)) ?? null;
  }

  /** The account's open reset links: none here. */
  async find(): Promise<never[]> {
    return [];
  }

  async flush(): Promise<void> {}

  /** Issue #3627 — the value store writes in SQL. */
  async execute(): Promise<Row[]> {
    return [];
  }

  /** A transaction that throws takes its rows with it, as a rollback does. */
  async transactional<T>(fn: (em: FakeEm) => Promise<T>): Promise<T> {
    const snapshot = new Map<string, Row[]>([...this.tables].map(([name, rows]) => [name, [...rows]]));
    try {
      return await fn(this);
    } catch (err) {
      this.tables.clear();
      for (const [name, rows] of snapshot) this.tables.set(name, rows);
      throw err;
    }
  }

  fork(): this {
    return this;
  }
}

type HookRegistration = { moduleId: string; entries: readonly CommandHookEntry[] };

function harness(hooks: readonly HookRegistration[] = []) {
  const em = new FakeEm();
  const audits: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      audits.push(structuredClone(input));
      return input as never;
    },
  };
  // The module's own buyer-self-service actions, bound as a composition binds them.
  const declared = (manifest.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: 'customer_accounts', action }));
  const registry = sealedCommandHookRegistry({
    hookableActions: (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'customer_accounts', ...declaration })),
    moduleDependencies: { [HOOK_MODULE]: ['customer_accounts'] },
    hooks,
    buyerSelfServiceActions: declared,
  });
  const grants = sealedBuyerSelfServiceGrants(declared);
  const bus = new CommandBus({ em } as never, audit as never, new EventBus<Record<string, EventBase>>(), {
    hooks: registry,
    buyerSelfServiceGrants: grants.registry,
  });
  // Issue #2023 — the self-registrations provision a personal Organization
  // first, as their child; here it is a row the transaction can take back.
  const personalOrganizations = {
    // Issue #2146 — the personal-membership rule allows every create here.
    assertMembershipAllowedWithin: async () => undefined,
    provisionFor: async (_context: unknown, input: { customerAccountId: string }) => {
      em.table('Organization').push({ id: PERSONAL_ORG, personalAccountId: input.customerAccountId });
      return { id: PERSONAL_ORG, administratorRoleId: PERSONAL_ROLE };
    },
  } as unknown as PersonalOrganizationProvisionApi;
  const port = new CustomerAccountCommandService({
    commandBus: bus,
    emFactory: () => em as never,
    // The account holds a second factor: the hook's record must say so.
    twoFactorEnrolments: async (ids) => new Set(ids),
    organizationFacts: () => ({
      organization: async () => null,
      isPersonalLocked: async () => false,
      isOwnPersonalOrganization: async () => false,
      findRole: async () => null,
      predefinedRoleId: async () => ROLE,
    }),
    personalOrganizations,
    sessions: { destroyAllForCustomer: async () => undefined },
    afterCommit: async (fn) => fn(),
    hash: async () => 'hashed',
  });
  const outbox = () => em.table('CommandOutboxEntry');
  return { em, audits, bus, port, outbox, personalOrganizations, socialGrant: grants.grantOf('customer_account.register_social') };
}

function seedAccount(em: FakeEm): CustomerAccount {
  const account = em.create(CustomerAccount, {
    id: randomUUID(),
    email: S.email,
    firstName: S.firstName,
    lastName: S.lastName,
    passwordHash: 'x',
    organizationId: ORG,
    organizationRoleId: ROLE,
    emailVerifiedAt: new Date('2026-11-01T00:00:00Z'),
    deletedAt: null,
    blockedAt: null,
    subtreeRollupEnabled: false,
    customFieldValues: { risk: S.customField },
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
  } as Partial<CustomerAccount>);
  em.persist(account);
  return account;
}

const asAdmin = <T>(fn: () => Promise<T>): Promise<T> =>
  withSystemScopeActingFor(ADMIN, 'customer_accounts unit test: hookable actions', fn);

const afterCommitEntry = (ref: (typeof ACCOUNTS)[keyof typeof ACCOUNTS]): CommandHookEntry => ({
  id: `outbox-${ref.action.replace(/[._]+/g, '-')}`,
  on: ref,
  phase: 'afterCommit',
  handler: async () => undefined,
});

const toRecord = (account: CustomerAccount): CustomerAccountRecord => toCustomerAccountRecord(account, true);

describe('customer_accounts declares three hookable actions (193 FR-110, FR-114)', () => {
  it('lists the three refs in its manifest, for both phases, beside the membership move', () => {
    // `changeOrganization` (`specs/192-organization-merge/` T069) is the fourth
    // declaration; its own tests sit with the membership Command.
    expect(manifest.hookableActions).toEqual(
      [ACCOUNTS.create, ACCOUNTS.updateProfile, ACCOUNTS.customFieldsUpdate, ACCOUNTS.changeOrganization].map((ref) => ({
        action: ref.action,
        objectType: ref.objectType,
        phases: ['beforeCommit', 'afterCommit'],
      })),
    );
  });
});

describe('customer_account.create is hookable', () => {
  const input = {
    email: S.email,
    password: 'correct horse battery staple',
    firstName: S.firstName,
    lastName: S.lastName,
    customFieldValues: { risk: S.customField },
  };

  it('supplies hookData and list-1 outboxData', async () => {
    const prepared = await prepareCustomerAccountCreate(input, { toRecord, hash: async () => 'hashed', personalMembership: () => ({ assertMembershipAllowedWithin: async () => undefined }) });
    const command = prepared.command({ organizationId: ORG, organizationRoleId: ROLE });
    const em = new FakeEm();
    const outcome = await command.run({ em } as never);
    expectHookableCommand(command, ACCOUNTS.create, { result: outcome.result, sentinels: SENTINELS });
  });

  it('hands a hook the new record, and an afterCommit handler a names-only row', async () => {
    const recording = recordingCommandHooks();
    const h = harness([
      { moduleId: HOOK_MODULE, entries: [recording.on(ACCOUNTS.create), afterCommitEntry(ACCOUNTS.create)] },
    ]);

    const created = await asAdmin(() =>
      h.port.create(
        { ...input, organizationId: ORG, organizationRoleId: ROLE },
        { extensions: { [HOOK_MODULE]: { code: 'E-1' } } },
      ),
    );

    expect(recording.calls).toHaveLength(1);
    expect(recording.calls[0]!.extension).toEqual({ code: 'E-1' });
    const data = recording.calls[0]!.data as CustomerAccountCreateHookData;
    expect(data.customerAccount).toMatchObject({ id: created.id, email: S.email, organizationId: ORG });
    expect(h.outbox().map((row) => row['data'])).toEqual([
      {
        customerAccountId: created.id,
        organizationId: ORG,
        changedFields: ['email', 'firstName', 'lastName', 'organizationId', 'organizationRoleId'],
        changedCustomFields: [],
      },
    ]);
  });
});

describe('the self-registrations run customer_account.create as a child (#2023)', () => {
  const veto = (): CommandHookEntry => ({
    id: 'veto-create',
    on: ACCOUNTS.create,
    phase: 'beforeCommit',
    handler: async () => {
      throw new Error('vetoed by acme_erp');
    },
  });

  it('createStandalone: the create hook sees the new account in its personal Organization, and one outbox row is written', async () => {
    const recording = recordingCommandHooks();
    const h = harness([{ moduleId: HOOK_MODULE, entries: [recording.on(ACCOUNTS.create), afterCommitEntry(ACCOUNTS.create)] }]);

    const created = await asAdmin(() =>
      h.port.createStandalone({ email: S.email, password: 'correct horse battery staple', firstName: S.firstName, lastName: S.lastName }),
    );

    expect(recording.calls).toHaveLength(1);
    // The registration is not hookable: the caller's extensions stay on the root.
    expect(recording.calls[0]!.extension).toBeUndefined();
    const data = recording.calls[0]!.data as CustomerAccountCreateHookData;
    expect(data.customerAccount).toMatchObject({ id: created.id, email: S.email, organizationId: PERSONAL_ORG });
    expect(h.outbox().map((row) => [row['action'], row['data']])).toEqual([
      [
        'customer_account.create',
        {
          customerAccountId: created.id,
          organizationId: PERSONAL_ORG,
          changedFields: ['email', 'firstName', 'lastName', 'organizationId', 'organizationRoleId'],
          changedCustomFields: [],
        },
      ],
    ]);
    expect(h.audits.map((entry) => entry.action).sort()).toEqual([
      'customer_account.create',
      'customer_account.register_standalone',
    ]);
  });

  it('createStandalone: a create hook that refuses writes no account, no Organization, no entry and no outbox row', async () => {
    const h = harness([{ moduleId: HOOK_MODULE, entries: [veto(), afterCommitEntry(ACCOUNTS.create)] }]);

    await expect(
      asAdmin(() =>
        h.port.createStandalone({ email: S.email, password: 'correct horse battery staple', firstName: S.firstName, lastName: S.lastName }),
      ),
    ).rejects.toThrow('vetoed by acme_erp');

    expect(h.em.table('CustomerAccount')).toEqual([]);
    expect(h.em.table('Organization')).toEqual([]);
    expect(h.audits).toEqual([]);
    expect(h.outbox()).toEqual([]);
  });

  async function registerSocial(h: ReturnType<typeof harness>) {
    const account = await prepareCustomerAccountCreate(
      { email: S.email, password: 'random', firstName: '', lastName: '', emailVerified: true },
      {
        toRecord: (row) => toCustomerAccountRecord(row, false),
        personalMembership: () => h.personalOrganizations,
        hash: async () => 'hashed',
      },
      { passwordChosen: false },
    );
    return withSystemScope('customer_accounts unit test: federated sign-in', () =>
      h.bus.run(
        makeRegisterSocialCommand(
          { personalOrganizations: h.personalOrganizations, buyerSelfService: h.socialGrant },
          { account, email: S.email, salesChannelId: randomUUID() },
        ),
      ),
    );
  }

  it('register_social: the create hook sees the new account, and one outbox row is written', async () => {
    const recording = recordingCommandHooks();
    const h = harness([{ moduleId: HOOK_MODULE, entries: [recording.on(ACCOUNTS.create), afterCommitEntry(ACCOUNTS.create)] }]);

    const created = await registerSocial(h);

    expect(recording.calls).toHaveLength(1);
    const data = recording.calls[0]!.data as CustomerAccountCreateHookData;
    expect(data.customerAccount).toMatchObject({ id: created.id, email: S.email, organizationId: PERSONAL_ORG });
    expect(data.customerAccount.emailVerifiedAt).not.toBeNull();
    expect(h.outbox().map((row) => row['action'])).toEqual(['customer_account.create']);
    expect(h.audits.map((entry) => entry.action).sort()).toEqual(['customer_account.create', 'customer_account.register_social']);
  });

  it('register_social: a create hook that refuses writes no account, no Organization, no entry and no outbox row', async () => {
    const h = harness([{ moduleId: HOOK_MODULE, entries: [veto(), afterCommitEntry(ACCOUNTS.create)] }]);

    await expect(registerSocial(h)).rejects.toThrow('vetoed by acme_erp');

    expect(h.em.table('CustomerAccount')).toEqual([]);
    expect(h.em.table('Organization')).toEqual([]);
    expect(h.audits).toEqual([]);
    expect(h.outbox()).toEqual([]);
  });
});

describe('customer_account.update_profile is hookable', () => {
  it('supplies hookData and list-1 outboxData', async () => {
    const em = new FakeEm();
    const account = seedAccount(em);
    const command = makeUpdateCustomerAccountProfileCommand({
      customerAccountId: account.id,
      patch: { email: S.emailNew },
      toRecord,
    });
    const outcome = await command.run({ em } as never);
    expectHookableCommand(command, ACCOUNTS.updateProfile, { result: outcome.result, sentinels: SENTINELS });
  });

  it('hands a hook the after-state and the names of what changed', async () => {
    const recording = recordingCommandHooks();
    const h = harness([
      { moduleId: HOOK_MODULE, entries: [recording.on(ACCOUNTS.updateProfile), afterCommitEntry(ACCOUNTS.updateProfile)] },
    ]);
    const account = seedAccount(h.em);

    await asAdmin(() =>
      h.port.updateProfile(account.id, { email: S.emailNew }, { extensions: { [HOOK_MODULE]: { code: 'E-2' } } }),
    );

    expect(recording.calls.map((call) => call.extension)).toEqual([{ code: 'E-2' }]);
    const data = recording.calls[0]!.data as CustomerAccountUpdateHookData;
    expect(data.customerAccount).toMatchObject({ id: account.id, email: S.emailNew, emailVerifiedAt: null, twoFactorEnabled: true });
    expect(data.changedFields).toEqual(['email', 'emailVerifiedAt']);
    expect(data.changedCustomFields).toEqual([]);
    expect(h.outbox().map((row) => row['data'])).toEqual([
      { customerAccountId: account.id, organizationId: ORG, changedFields: ['email', 'emailVerifiedAt'], changedCustomFields: [] },
    ]);
  });
});

describe('customer.custom_fields.update is hookable', () => {
  it('supplies hookData and list-1 outboxData', async () => {
    const em = new FakeEm();
    const account = seedAccount(em);
    const command = makeSetCustomerCustomFieldValuesCommand({
      customerAccountId: account.id,
      merge: async (current) => ({ ...current, tier: S.customFieldNew }),
      toRecord,
    });
    const outcome = await command.run({ em } as never);
    expectHookableCommand(command, ACCOUNTS.customFieldsUpdate, { result: outcome.result, sentinels: SENTINELS });
  });

  it('hands a hook the after-state and the custom-field keys that changed', async () => {
    const recording = recordingCommandHooks();
    const h = harness([
      {
        moduleId: HOOK_MODULE,
        entries: [recording.on(ACCOUNTS.customFieldsUpdate), afterCommitEntry(ACCOUNTS.customFieldsUpdate)],
      },
    ]);
    const account = seedAccount(h.em);

    await asAdmin(() =>
      h.port.setCustomFieldValues(account.id, async (current) => ({ ...current, tier: S.customFieldNew }), {
        extensions: { [HOOK_MODULE]: { code: 'E-3' } },
      }),
    );

    expect(recording.calls.map((call) => call.extension)).toEqual([{ code: 'E-3' }]);
    const data = recording.calls[0]!.data as CustomerAccountUpdateHookData;
    expect(data.customerAccount.customFieldValues).toEqual({ risk: S.customField, tier: S.customFieldNew });
    expect(data.changedFields).toEqual([]);
    expect(data.changedCustomFields).toEqual(['tier']);
    expect(h.outbox().map((row) => row['data'])).toEqual([
      { customerAccountId: account.id, organizationId: ORG, changedFields: [], changedCustomFields: ['tier'] },
    ]);
  });
});

describe('a no-op write still runs its hooks once (no stale-retry branch)', () => {
  // Neither update Command answers `skipAudit` or retries: a save that changes
  // nothing records its entry, as it always did, and so runs each hook once
  // with empty change lists. The bus runs hooks on a `skipAudit` outcome too,
  // so a stale-and-retry branch would double them; there is none here.
  it('customer_account.update_profile with an unchanged patch', async () => {
    const recording = recordingCommandHooks();
    const h = harness([
      { moduleId: HOOK_MODULE, entries: [recording.on(ACCOUNTS.updateProfile), afterCommitEntry(ACCOUNTS.updateProfile)] },
    ]);
    const account = seedAccount(h.em);

    await asAdmin(() => h.port.updateProfile(account.id, { firstName: S.firstName }));

    expect(recording.calls).toHaveLength(1);
    expect((recording.calls[0]!.data as CustomerAccountUpdateHookData).changedFields).toEqual([]);
    expect(h.outbox()).toHaveLength(1);
    expect(h.audits).toHaveLength(1);
  });

  it('customer.custom_fields.update with a merge that changes nothing', async () => {
    const recording = recordingCommandHooks();
    const h = harness([
      {
        moduleId: HOOK_MODULE,
        entries: [recording.on(ACCOUNTS.customFieldsUpdate), afterCommitEntry(ACCOUNTS.customFieldsUpdate)],
      },
    ]);
    const account = seedAccount(h.em);

    await asAdmin(() => h.port.setCustomFieldValues(account.id, async (current) => current));

    expect(recording.calls).toHaveLength(1);
    expect((recording.calls[0]!.data as CustomerAccountUpdateHookData).changedCustomFields).toEqual([]);
    expect(h.outbox().map((row) => row['data'])).toEqual([
      { customerAccountId: account.id, organizationId: ORG, changedFields: [], changedCustomFields: [] },
    ]);
    expect(h.audits).toHaveLength(1);
  });
});

describe('customerAccountCommandPort forwards extensions (193 T003)', () => {
  const cases: ReadonlyArray<{
    name: string;
    run: (port: CustomerAccountCommandService, id: string, extensions: Record<string, unknown>) => Promise<unknown>;
  }> = [
    {
      name: 'create',
      run: (port, _id, extensions) =>
        port.create(
          {
            email: S.emailNew,
            password: 'correct horse battery staple',
            firstName: S.firstName,
            lastName: S.lastName,
            organizationId: ORG,
            organizationRoleId: ROLE,
          },
          { extensions },
        ),
    },
    { name: 'updateProfile', run: (port, id, extensions) => port.updateProfile(id, { firstName: 'Changed' }, { extensions }) },
    {
      name: 'setCustomFieldValues',
      run: (port, id, extensions) =>
        port.setCustomFieldValues(id, async (current) => ({ ...current, tier: 'gold' }), { extensions }),
    },
  ];

  for (const { name, run } of cases) {
    it(`${name}: answers 422 COMMAND_EXTENSION_UNCLAIMED for a key no present hook module claims, before any write`, async () => {
      const h = harness([
        {
          moduleId: HOOK_MODULE,
          entries: [
            recordingCommandHooks().on(ACCOUNTS.create),
            recordingCommandHooks().on(ACCOUNTS.updateProfile),
            recordingCommandHooks().on(ACCOUNTS.customFieldsUpdate),
          ],
        },
      ]);
      const account = seedAccount(h.em);
      const fieldsOf = (row: CustomerAccount) => Object.fromEntries(Object.entries(row));
      const before = fieldsOf(account);

      const err = await asAdmin(() => run(h.port, account.id, { acme_typo: { code: 'x' } })).catch((e: unknown) => e);

      expect(err).toMatchObject({
        statusCode: 422,
        code: 'COMMAND_EXTENSION_UNCLAIMED',
        details: [{ path: 'extensions.acme_typo' }],
      });
      expect(h.audits).toEqual([]);
      expect(h.em.table('CustomerAccount')).toHaveLength(1);
      expect(fieldsOf(account)).toEqual(before);
    });
  }
});

describe('none of the three is reversible (176 R-20; 193 hookable-writers.md §4.1)', () => {
  /** A Command's outcome: the caller result and the audit states, never a stored revert state. */
  const OUTCOME_KEYS = new Set<keyof CommandOutcome<unknown>>(['result', 'before', 'after', 'skipAudit']);

  async function outcomes(): Promise<Array<{ action: string; outcome: CommandOutcome<unknown> }>> {
    const em = new FakeEm();
    const account = seedAccount(em);
    const prepared = await prepareCustomerAccountCreate(
      { email: S.emailNew, password: 'correct horse battery staple', firstName: S.firstName, lastName: S.lastName },
      { toRecord, hash: async () => 'hashed', personalMembership: () => ({ assertMembershipAllowedWithin: async () => undefined }) },
    );
    const commands: Array<Command<unknown>> = [
      prepared.command({ organizationId: ORG, organizationRoleId: ROLE }) as Command<unknown>,
      makeUpdateCustomerAccountProfileCommand({ customerAccountId: account.id, patch: { firstName: 'Changed' }, toRecord }),
      makeSetCustomerCustomFieldValuesCommand({
        customerAccountId: account.id,
        merge: async (current) => ({ ...current, tier: 'gold' }),
        toRecord,
      }),
    ];
    const ran: Array<{ action: string; outcome: CommandOutcome<unknown> }> = [];
    for (const command of commands) ran.push({ action: command.action, outcome: await command.run({ em } as never) });
    return ran;
  }

  it('each Command returns a result and audit states only, and no revert state', async () => {
    const ran = await outcomes();
    expect(ran.map((entry) => entry.action)).toEqual(
      [ACCOUNTS.create, ACCOUNTS.updateProfile, ACCOUNTS.customFieldsUpdate].map((ref) => ref.action),
    );
    for (const { action, outcome } of ran) {
      expect(Object.keys(outcome).filter((key) => !OUTCOME_KEYS.has(key as keyof CommandOutcome<unknown>)), action).toEqual(
        [],
      );
    }
  });

  it('the module wires nothing into the stored-revert undo of feature 054', () => {
    const root = fileURLToPath(new URL('../..', import.meta.url));
    const sources = (readdirSync(root, { recursive: true, encoding: 'utf8' }) as string[]).filter(
      (path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path),
    );
    expect(sources, 'the scan reads the module source').toContain(join('backend', 'commands', 'customer-account-create.command.ts'));
    const offenders = sources.filter((path) =>
      /\b(applyUndo|RevertRecord|RevertHandlers|revertState)\b/.test(readFileSync(join(root, path), 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
