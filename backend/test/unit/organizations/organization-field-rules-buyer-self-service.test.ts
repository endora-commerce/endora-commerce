import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { ORGANIZATION_FIELD_SET, type CustomerAccountRecord, type FieldOverride } from '@endora-commerce/contracts';
import { CommandBus, type Command } from '@endora-commerce/platform/commands';
import { BuyerSelfServiceGrantRegistry, CommandHookRegistry, FormRegistry } from '@endora-commerce/platform/composition';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { runWithTenantContext, type TenantContext } from '../../../src/tenancy/tenant-context.js';

import { manifest } from '../../../../packages/modules/organizations/src/manifest.js';
import { makeConvertToCompanyCommand } from '../../../../packages/modules/organizations/src/backend/commands/convert-to-company.command.js';
import { makeCreateOrganizationCommand } from '../../../../packages/modules/organizations/src/backend/commands/create-organization.command.js';
import { makeProvisionPersonalOrganizationCommand } from '../../../../packages/modules/organizations/src/backend/commands/provision-personal-organization.command.js';
import { makeMergeFinalizeCommand } from '../../../../packages/modules/organizations/src/backend/commands/merge-finalize.command.js';
import { makeMergeStartCommand } from '../../../../packages/modules/organizations/src/backend/commands/merge-start.command.js';
import { makeRegisterOrganizationCommand } from '../../../../packages/modules/organizations/src/backend/commands/register-organization.command.js';
import type { Organization } from '../../../../packages/modules/organizations/src/backend/entities/organization.entity.js';
import { organizationFieldSetRegistration } from '../../../../packages/modules/organizations/src/backend/forms/organization-field-set.js';
import { PersonalOrganizationService } from '../../../../packages/modules/organizations/src/backend/services/personal-organization-service.js';

/**
 * `specs/193-admin-form-extensions/` T088, WP-E1 half (D-300.3, D-300.10,
 * issue #2027): a deployment tightens a rule on the organization field set.
 * An operator's create is bound by it; the storefront self-registration, which
 * runs under the anonymous `system` actor, is skipped because
 * `organization.register` claims `buyerSelfService` (with its grant, 189 D-296.14) — and only
 * because it does, and only because `organizations` lists the action in its
 * manifest.
 *
 * Composed the way `composeModules` composes it: `organizations`' real field
 * set, writer registration, hookable actions and buyer self-service actions,
 * and a deployment override, sealed into a `FormRegistry` that the command-hook
 * registry consults on the real `CommandBus`. Each Command is `organizations`'
 * own — its action, its hook data, its flag. The registration and create
 * Commands get a stand-in `run` answering the record; the provisioning and the
 * merge run their own `run` on a stand-in `em`, because what they hand the
 * check is computed there (the outcome, the re-find, the row's id).
 */

const ORG_ID = '00000000-0000-4000-8000-000000193f01';
const CHANNEL = '00000000-0000-4000-8000-000000193f02';
const ACCOUNT_ID = '00000000-0000-4000-8000-000000193f03';

/**
 * The deployment refuses reverse-charge customers. It keeps `vat_payer`: a
 * personal organisation is provisioned with it, and composition refuses a rule
 * that excludes a system value (D-300.31).
 */
const OVERRIDE: FieldOverride = {
  target: 'organization.vatStatus',
  validation: { options: ['vat_payer', 'vat_exempt'] },
  reason: 'This deployment does not trade under reverse charge.',
};

/** …and caps a name at its ERP's length (D-300.26). */
const NAME_OVERRIDE: FieldOverride = {
  target: 'organization.name',
  validation: { maxLength: 20 },
  reason: 'The ERP holds 20 characters of a name.',
};

function organization(vatStatus: string, name = 'Acme'): Organization {
  return {
    id: ORG_ID,
    name,
    legalName: null,
    taxId: 'PL5260001246',
    status: 'active',
    vatStatus,
    isPersonal: false,
    customerGroupId: null,
    registeredAddress: { street: 'ul. Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
    orderConfirmationEmails: [],
    fulfilmentStrategy: null,
    fulfilmentStrategyWarehouseOrder: null,
    parentId: null,
    path: `/${ORG_ID}/`,
    version: 1,
    customFieldValues: {},
    createdAt: new Date('2026-11-28T00:00:00Z'),
    updatedAt: new Date('2026-11-28T00:00:00Z'),
    deletedAt: null,
  } as unknown as Organization;
}

/**
 * `specs/189-command-middleware/` D-296.14 — the grants this module's
 * `registerModule` receives, minted by the registry the default harness' bus
 * binds against.
 */
const GRANTS = new BuyerSelfServiceGrantRegistry();
GRANTS.seal((manifest.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: 'organizations', action })));

function harness(
  options: {
    readonly buyerSelfServiceActions?: readonly string[];
    readonly overrides?: readonly FieldOverride[];
    /** The organizations the stand-in `em` holds, for the Commands whose own `run` reads them. */
    readonly rows?: readonly Organization[];
  } = {},
) {
  const committed: string[] = [];
  let pending: string[] = [];
  const rows = new Map<string, Organization>((options.rows ?? []).map((row) => [row.id, row]));
  const matches = (row: Organization, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([key, value]) => (row as unknown as Record<string, unknown>)[key] === value);
  // Enough of an `EntityManager` for `organizations`' own Commands: rows by
  // filter, a create that stores on flush, and the row lock as a no-op.
  const em = {
    async transactional<T>(cb: (inner: EntityManager) => Promise<T>): Promise<T> {
      pending = [];
      const result = await cb(em as unknown as EntityManager);
      committed.push(...pending);
      return result;
    },
    findOne: async (_entity: unknown, where: Record<string, unknown>) => [...rows.values()].find((row) => matches(row, where)) ?? null,
    create: (_entity: unknown, data: Record<string, unknown>) => ({ ...data }) as unknown as Organization,
    persist: (row: Organization) => ({
      flush: async () => {
        rows.set(row.id, row);
      },
    }),
    flush: async () => undefined,
    execute: async () => [],
  };
  const orm = { em: { fork: () => em } } as unknown as MikroORM;
  const audit = {
    recordWithin(_em: EntityManager, entry: { action: string }) {
      pending.push(entry.action);
      return {} as never;
    },
  } as unknown as AuditPort;
  const hookableActions = (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'organizations', ...declaration }));
  const moduleDependencies = { organizations: [], acme: ['organizations'] };

  const forms = new FormRegistry();
  forms.registerFieldSets('organizations', [organizationFieldSetRegistration]);
  forms.seal({
    fieldSets: [{ moduleId: 'organizations', set: ORGANIZATION_FIELD_SET }],
    adminForms: (manifest.adminForms ?? []).map((form) => ({ moduleId: 'organizations', form })),
    formOverrides: (options.overrides ?? [OVERRIDE, NAME_OVERRIDE]).map((override) => ({ moduleId: 'acme', override })),
    inputControls: [],
    hookableActions,
    moduleDependencies,
    permissionCodes: (manifest.permissions ?? []).map((permission) => permission.code),
    origins: { organizations: 'core', acme: 'deployment' },
    installedPackageNames: {},
  });
  const hooks = new CommandHookRegistry();
  hooks.seal({
    hookableActions,
    moduleDependencies,
    commandHookOrder: {},
    buyerSelfServiceActions: (options.buyerSelfServiceActions ?? manifest.buyerSelfServiceActions ?? []).map((action) => ({
      moduleId: 'organizations',
      action,
    })),
  });
  hooks.useFieldRuleCheck(forms);
  // A harness listing other actions composes its own grants; the module's
  // (`GRANTS`) then bind on none of them.
  let grants = GRANTS;
  if (options.buyerSelfServiceActions !== undefined) {
    grants = new BuyerSelfServiceGrantRegistry();
    grants.seal(options.buyerSelfServiceActions.map((action) => ({ moduleId: 'organizations', action })));
  }
  const bus = new CommandBus(orm, audit, new EventBus<Record<string, EventBase>>(), { hooks, buyerSelfServiceGrants: grants });
  return { bus, committed, rows, em: em as unknown as EntityManager, grantOf: (action: string) => grants.grant('organizations', action) };
}

/** `organizations`' Command, with `run` answering `result` and writing nothing. */
function standIn<T>(command: Command<T>, result: T): Command<T> {
  return { ...command, run: async () => ({ result, before: null, after: { status: 'active' } }) };
}

const account: Command<CustomerAccountRecord> = {
  action: 'customer_account.create',
  objectType: 'customer_account',
  objectId: ACCOUNT_ID,
  run: async () => ({ result: { id: ACCOUNT_ID } as CustomerAccountRecord }),
};

function register(vatStatus: 'vat_payer' | 'reverse_charge') {
  const command = makeRegisterOrganizationCommand(
    { events: { emit: () => undefined } as never, buyerSelfService: GRANTS.grant('organizations', 'organization.register') },
    {
      request: { organization: { name: 'Acme', taxId: 'PL5260001246', vatStatus } } as never,
      taxId: 'PL5260001246',
      salesChannelId: CHANNEL,
      customFieldValues: { organization: {}, customer: {} },
      lookupRow: null,
      account: { command: () => account } as never,
    },
  );
  return standIn(command, { organization: organization(vatStatus), customerAccount: { id: ACCOUNT_ID } as CustomerAccountRecord, verificationToken: 'token' });
}

function create(vatStatus: 'vat_payer' | 'reverse_charge') {
  const command = makeCreateOrganizationCommand(
    { membership: { replaceChannelsForEntity: async () => ({}) as never } },
    {
      name: 'Acme',
      taxId: 'PL5260001246',
      registeredAddress: { street: 'ul. Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
      status: 'active',
      vatStatus,
      salesChannelIds: [CHANNEL],
    },
  );
  return standIn(command, organization(vatStatus));
}

const anonymous: TenantContext = { mode: 'system', actor: { kind: 'system' } };
const operator: TenantContext = { mode: 'all', actor: { kind: 'admin', id: 'admin-1' } };
const as = <T>(tenant: TenantContext, fn: () => Promise<T>): Promise<T> => runWithTenantContext(tenant, fn);

async function refusal(run: Promise<unknown>): Promise<{ statusCode?: number; code?: string; details?: unknown }> {
  const error = await run.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error, 'the write was expected to be refused').not.toBeNull();
  return error as { statusCode?: number; code?: string; details?: unknown };
}

describe('a tightened organization rule and the buyer self-registration (T088, D-300.10)', () => {
  it('binds an operator create', async () => {
    const h = harness();
    const error = await refusal(as(operator, () => h.bus.run(create('reverse_charge'))));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(error.details).toEqual([expect.objectContaining({ path: 'vatStatus', code: 'not_an_option' })]);
    expect(h.committed).toEqual([]);
  });

  it('lets a create that satisfies the rule through', async () => {
    const h = harness();
    await as(operator, () => h.bus.run(create('vat_payer')));
    expect(h.committed).toEqual(['organization.create']);
  });

  it('binds an anonymous system write that is not declared buyer self-service (fail closed)', async () => {
    const h = harness();
    const error = await refusal(as(anonymous, () => h.bus.run(create('reverse_charge'))));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
  });

  it('skips the storefront self-registration, which runs as the anonymous system actor', async () => {
    const h = harness();
    await as(anonymous, () => h.bus.run(register('reverse_charge')));
    expect(h.committed).toEqual(['organization.register']);
  });

  it('ignores the flag under an operator: a registration Command an admin runs is bound', async () => {
    const h = harness();
    const error = await refusal(as(operator, () => h.bus.run(register('reverse_charge'))));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
  });

  it('refuses the flag outright where the manifest does not list the action', async () => {
    const h = harness({ buyerSelfServiceActions: [] });
    const error = await refusal(as(anonymous, () => h.bus.run(register('vat_payer'))));
    expect((error as Error).name).toBe('UndeclaredBuyerSelfServiceActionError');
    expect(h.committed).toEqual([]);
  });

  it("refuses organization.register claimed with customer_accounts' grant, or with a bare true (189 D-296.14)", async () => {
    const h = harness();
    const accounts = new BuyerSelfServiceGrantRegistry();
    accounts.seal([{ moduleId: 'customer_accounts', action: 'customer_account.register_standalone' }]);
    const foreign = { ...register('vat_payer'), buyerSelfService: accounts.grant('customer_accounts', 'customer_account.register_standalone') };
    expect(await refusal(as(anonymous, () => h.bus.run(foreign)))).toMatchObject({ statusCode: 500, code: 'COMMAND_BUYER_SELF_SERVICE_UNBOUND' });
    const bare = { ...register('vat_payer'), buyerSelfService: true } as unknown as Command<unknown>;
    expect(await refusal(as(anonymous, () => h.bus.run(bare)))).toMatchObject({ statusCode: 500, code: 'COMMAND_BUYER_SELF_SERVICE_UNBOUND' });
    expect(h.committed).toEqual([]);
  });
});

/** `organization.convert_to_company`, run as an operator: the run stands in for the write and names what it changed. */
function convert(name: string) {
  const command = makeConvertToCompanyCommand(
    { accounts: { listByOrganization: async () => [] } },
    {
      organizationId: ORG_ID,
      input: {
        name,
        taxId: 'PL5260001246',
        registeredAddress: { street: 'ul. Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
        vatStatus: 'vat_payer',
      },
    },
  );
  // The real run sets `changedFields` before the hooks; the stand-in does what it would.
  return {
    ...command,
    hookData: (org: Organization) => ({ ...(command.hookData!(org) as object), changedFields: ['isPersonal', 'name', 'registeredAddress', 'taxId'] }),
    run: async () => ({ result: organization('vat_payer', name), before: null, after: { status: 'active' } }),
  } as Command<Organization>;
}

describe('a tightened name rule and the personal → company conversion (D-300.26)', () => {
  it('refuses a conversion whose name breaks the rule', async () => {
    const h = harness();
    const error = await refusal(as(operator, () => h.bus.run(convert('A company name far beyond twenty characters'))));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(error.details).toEqual([expect.objectContaining({ path: 'name', code: 'too_long' })]);
    expect(h.committed).toEqual([]);
  });

  it('lets a conversion whose name keeps the rule through', async () => {
    const h = harness();
    await as(operator, () => h.bus.run(convert('Acme Sp. z o.o.')));
    expect(h.committed).toEqual(['organization.convert_to_company']);
  });
});

describe('a rule against the value provisioning writes (D-300.31)', () => {
  it('refuses at composition a narrowing of vatStatus that leaves out vat_payer', () => {
    expect(() =>
      harness({ overrides: [{ target: 'organization.vatStatus', validation: { options: ['vat_exempt', 'reverse_charge'] }, reason: 'No VAT payers.' }] }),
    ).toThrow(/rule-excludes-system-value.*vatStatus|vatStatus.*rule-excludes-system-value/su);
  });
});

/** `organization.personal.provision`, `organizations`' own Command, its `run` included, naming the organisation `name`. */
function provision(name: string, child: boolean): Command<Organization> {
  return makeProvisionPersonalOrganizationCommand({ name: () => name }, { customerAccountId: ACCOUNT_ID, email: 'solo@example.test' }, { child });
}

/** An account's personal organisation that already exists — what the repair and the detach re-find. */
const existingPersonal = (): Organization =>
  ({ ...organization('vat_exempt', 'Ada Lovelace'), isPersonal: true, taxId: null, personalAccountId: ACCOUNT_ID }) as unknown as Organization;

/** A deployment that requires a VAT status the seal admits: every organisation has one. */
const VAT_REQUIRED: FieldOverride = {
  target: 'organization.vatStatus',
  validation: { required: true },
  reason: 'Every organisation states its VAT status.',
};

function personalOrganizations(h: ReturnType<typeof harness>): PersonalOrganizationService {
  const account = { id: ACCOUNT_ID, email: 'ada@example.test', firstName: 'Ada', lastName: 'Lovelace', organizationId: null } as unknown as CustomerAccountRecord;
  return new PersonalOrganizationService(
    () => h.em,
    { read: { findById: async () => account }, write: {} } as never,
    {} as AuditPort,
    undefined,
    h.bus,
  );
}

const LONG_NAME = 'Konstantyna Wielkopolska-Przybyszewska';

describe('personal-organisation provisioning is held (D-300.31)', () => {
  it('refuses a repair or a system createStandalone whose derived name breaks a tightened name rule', async () => {
    const h = harness();
    const error = await refusal(as(anonymous, () => h.bus.run(provision(LONG_NAME, false))));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(error.details).toEqual([expect.objectContaining({ path: 'name', code: 'too_long' })]);
    expect(h.committed).toEqual([]);
  });

  it('refuses the operator’s detach-to-personal on the same rule', async () => {
    const h = harness();
    const error = await refusal(as(operator, () => h.bus.run(provision(LONG_NAME, false))));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
  });

  it('skips the storefront registration: its root is buyer self-service, and the provisioning runs as its child', async () => {
    const h = harness({ buyerSelfServiceActions: ['organization.register', 'customer_account.register_standalone'] });
    const root: Command<null> = {
      action: 'customer_account.register_standalone',
      objectType: 'customer_account',
      objectId: ACCOUNT_ID,
      buyerSelfService: h.grantOf('customer_account.register_standalone'),
      run: async (ctx) => {
        await ctx.run!(provision(LONG_NAME, true));
        return { result: null, before: null, after: { status: 'active' } };
      },
    };
    await as(anonymous, () => h.bus.run(root));
    // The child answers skipAudit: the caller's one entry records the account and its organisation.
    expect(h.committed).toEqual(['customer_account.register_standalone']);
  });

  it('never refuses the detach for a writePermission on the fixed vat_payer the operator did not choose', async () => {
    const h = harness({
      overrides: [{ target: 'organization.vatStatus', writePermission: 'organizations:change-tax-id', reason: 'Only tax staff change VAT status.' }],
    });
    await as(operator, () => h.bus.run(provision('Ada Lovelace', false)));
    expect(h.committed).toEqual(['organization.personal.provision']);
  });

  it('creates the row under its own id, which is the Command’s object (not the account’s)', async () => {
    const h = harness();
    const command = provision('Ada Lovelace', false);
    const organization = await as(operator, () => h.bus.run(command));
    expect(organization.id).toEqual(expect.any(String));
    expect(command.objectId).toBe(organization.id);
    expect(command.objectId).not.toBe(ACCOUNT_ID);
    expect(h.rows.get(organization.id)).toMatchObject({ isPersonal: true, vatStatus: 'vat_payer', personalAccountId: ACCOUNT_ID });
    expect(h.committed).toEqual(['organization.personal.provision']);
  });

  it('re-finds an existing organisation inside the Command (the race guard): nothing written, nothing recorded', async () => {
    const h = harness({ rows: [existingPersonal()] });
    const command = provision('Ada Lovelace', false);
    const found = await as(operator, () => h.bus.run(command));
    expect(found.id).toBe(ORG_ID);
    expect(command.hookData!(found)).toMatchObject({ created: false });
    expect(h.rows.size).toBe(1);
    expect(h.committed).toEqual([]);
  });

  it('holds a re-find inside the Command (the race) to the row’s stored values, not to an empty record', async () => {
    const h = harness({ rows: [existingPersonal()], overrides: [VAT_REQUIRED] });
    const found = await as(operator, () => h.bus.run(provision('Ada Lovelace', false)));
    expect(found.id).toBe(ORG_ID);
    expect(h.committed).toEqual([]);
  });

  it('answers the detach with the existing organisation under a rule the seal admits, running no Command', async () => {
    const h = harness({ rows: [existingPersonal()], overrides: [VAT_REQUIRED] });
    const found = await as(operator, () => personalOrganizations(h).provisionPersonalOrganizationFor(ACCOUNT_ID));
    expect(found.id).toBe(ORG_ID);
    expect(h.committed).toEqual([]);
  });

  it('never refuses provisioning for a tightened required on a field it leaves empty', async () => {
    const h = harness({
      overrides: [{ target: 'organization.orderConfirmationEmails', validation: { required: true }, reason: 'Every organisation names a recipient.' }],
    });
    await as(operator, () => h.bus.run(provision('Ada Lovelace', false)));
    expect(h.committed).toEqual(['organization.personal.provision']);
  });
});

// ---------------------------------------------------------------------------
// The merge is held (D-300.28)
// ---------------------------------------------------------------------------

const LOSER_ID = '00000000-0000-4000-8000-000000193f04';
const survivorRow = (): Organization =>
  ({ ...organization('vat_payer', 'Acme'), orderConfirmationEmails: ['ops@acme.test'] }) as unknown as Organization;
const loserRow = (overrides: Record<string, unknown> = {}): Organization =>
  ({ ...organization('vat_payer', 'Acme Sp. z o.o.'), id: LOSER_ID, orderConfirmationEmails: [], ...overrides }) as unknown as Organization;

const MERGE_ID = '00000000-0000-4000-8000-000000193f05';

/**
 * `organization.merge.start`, `organizations`' own Command with its own `run`:
 * it locks and reads both rows, asks the host's refusals, computes the
 * outcome (`mergedSurvivorFields`) its hook data carries, and records the
 * merge through the platform — here a stand-in answering the merge row.
 */
function start(fieldChoices: Record<string, 'survivor' | 'loser'>): Command<unknown> {
  return makeMergeStartCommand(
    { recordMerge: () => ({ begin: async () => ({ id: MERGE_ID }) }) as never },
    { mergeId: MERGE_ID, survivorId: ORG_ID, loserId: LOSER_ID, fieldChoices, customFieldChoices: {}, source: null, participantCounts: {} },
  ) as unknown as Command<unknown>;
}

/** `organization.merge.finalize`, its own `run`, over the merge row `start` recorded with these choices. */
function finalize(fieldChoices: Record<string, 'survivor' | 'loser'>): Command<{ survivor: Organization }> {
  return makeMergeFinalizeCommand(
    {
      recordMerge: () => ({ getWithin: async () => ({ id: MERGE_ID, source: null, fieldChoices, customFieldChoices: {} }) }) as never,
    },
    { mergeId: MERGE_ID, hostType: 'organization', survivorId: ORG_ID, loserId: LOSER_ID, batchSize: 100 } as never,
  ) as unknown as Command<{ survivor: Organization }>;
}

const pair = (loser: Record<string, unknown> = {}): Organization[] => [survivorRow(), loserRow(loser)];

const WRITE_VAT = { target: 'organization.vatStatus', writePermission: 'organizations:change-tax-id', reason: 'Only tax staff change VAT status.' } as const;
const EMAIL_PATTERN = { target: 'organization.orderConfirmationEmails', validation: { pattern: '@acme\\.test$' }, reason: 'Confirmations go to our own domain.' } as const;

describe('the merge is held to the survivor’s rules (D-300.28)', () => {
  it('refuses at start a chosen loser value that breaks a tightened rule, recording nothing', async () => {
    const h = harness({ rows: pair({ name: 'Acme Spolka z ograniczona odpowiedzialnoscia' }) });
    const error = await refusal(as(operator, () => h.bus.run(start({ name: 'loser' }))));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(error.details).toEqual([expect.objectContaining({ path: 'name', code: 'too_long' })]);
    expect(h.committed).toEqual([]);
  });

  it('forbids at start a changed field whose writePermission the admin lacks', async () => {
    const h = harness({ overrides: [WRITE_VAT], rows: pair({ vatStatus: 'vat_exempt' }) });
    const error = await refusal(as(operator, () => h.bus.run(start({ vatStatus: 'loser' }))));
    expect(error).toMatchObject({ statusCode: 403, code: 'FIELD_WRITE_FORBIDDEN' });
    expect(error.details).toEqual([expect.objectContaining({ path: 'vatStatus' })]);
    expect(h.committed).toEqual([]);
  });

  it('holds the e-mail union like any changed field: a recipient the rule refuses stops the start', async () => {
    const h = harness({ overrides: [EMAIL_PATTERN], rows: pair({ orderConfirmationEmails: ['buyer@elsewhere.test'] }) });
    const error = await refusal(as(operator, () => h.bus.run(start({}))));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(error.details).toEqual([expect.objectContaining({ path: 'orderConfirmationEmails', code: 'pattern' })]);
  });

  it('holds a system actor’s start to validation, never to writePermission (FR-043)', async () => {
    const h = harness({ overrides: [WRITE_VAT], rows: pair({ vatStatus: 'vat_exempt' }) });
    await as(anonymous, () => h.bus.run(start({ vatStatus: 'loser' })));
    expect(h.committed).toEqual(['organization.merge.start']);
  });

  it('starts a merge whose outcome keeps every rule, its hook data carrying the outcome `run` computed', async () => {
    const h = harness({ overrides: [WRITE_VAT, EMAIL_PATTERN], rows: pair({ orderConfirmationEmails: ['sales@acme.test'] }) });
    const command = start({ name: 'loser' });
    await as(operator, () => h.bus.run(command));
    expect(h.committed).toEqual(['organization.merge.start']);
    expect((command.hookData!(undefined as never) as { survivor: unknown }).survivor).toEqual({
      after: {
        name: 'Acme Sp. z o.o.',
        taxId: 'PL5260001246',
        vatStatus: 'vat_payer',
        registeredAddress: { street: 'ul. Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
        fulfilmentStrategy: null,
        fulfilmentStrategyWarehouseOrder: null,
        orderConfirmationEmails: ['ops@acme.test', 'sales@acme.test'],
      },
      changed: ['name', 'orderConfirmationEmails'],
    });
  });

  it('refuses at finalize, the backstop, a value a rule deployed mid-merge refuses — under the runner’s system actor', async () => {
    const h = harness({ rows: pair({ name: 'Acme Spolka z ograniczona odpowiedzialnoscia' }) });
    const error = await refusal(as(anonymous, () => h.bus.run(finalize({ name: 'loser' }))));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(error.details).toEqual([expect.objectContaining({ path: 'name', code: 'too_long' })]);
    expect(h.committed).toEqual([]);
  });

  it('finalizes a merge the rules admit, holding exactly the fields it changed', async () => {
    const h = harness({ rows: pair({ orderConfirmationEmails: ['sales@acme.test'], vatStatus: 'vat_exempt' }) });
    const command = finalize({ vatStatus: 'loser' });
    const { survivor } = await as(anonymous, () => h.bus.run(command));
    expect(survivor).toMatchObject({ vatStatus: 'vat_exempt', orderConfirmationEmails: ['ops@acme.test', 'sales@acme.test'] });
    expect((command.hookData!({ survivor, finalized: true, mergedAt: new Date() } as never) as { changedFields: string[] }).changedFields).toEqual([
      'orderConfirmationEmails',
      'vatStatus',
    ]);
    expect(h.committed).toEqual(['organization.merge.finalize']);
  });
});

