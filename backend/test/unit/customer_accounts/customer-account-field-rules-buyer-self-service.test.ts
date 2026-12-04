import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { MikroORM } from '@mikro-orm/postgresql';
import {
  CUSTOMER_ACCOUNT_FIELD_SET,
  type CustomerAccountRecord,
  type FieldOverride,
} from '@endora-commerce/contracts';
import { CommandBus, type Command } from '@endora-commerce/platform/commands';
import { BuyerSelfServiceGrantRegistry, CommandHookRegistry, FormRegistry } from '@endora-commerce/platform/composition';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { runWithTenantContext, type TenantContext } from '../../../src/tenancy/tenant-context.js';

import { manifest } from '../../../../packages/modules/customer_accounts/src/manifest.js';
import { manifest as customersManifest } from '../../../../packages/modules/customers/src/manifest.js';
import {
  ANONYMIZED_CUSTOMER_NAME,
  makeAnonymizeCustomerAccountCommand,
} from '../../../../packages/modules/customer_accounts/src/backend/commands/customer-account-anonymize.command.js';
import { prepareCustomerAccountCreate } from '../../../../packages/modules/customer_accounts/src/backend/commands/customer-account-create.command.js';
import { makeSetCustomerCustomFieldValuesCommand } from '../../../../packages/modules/customer_accounts/src/backend/commands/customer-account-lifecycle.commands.js';
import { makeUpdateCustomerAccountProfileCommand } from '../../../../packages/modules/customer_accounts/src/backend/commands/customer-account-profile.commands.js';
import { makeRegisterSocialCommand } from '../../../../packages/modules/customer_accounts/src/backend/commands/customer-account-register-social.command.js';
import { makeRegisterStandaloneCommand } from '../../../../packages/modules/customer_accounts/src/backend/commands/customer-account-register-standalone.command.js';
import { CustomerAccount } from '../../../../packages/modules/customer_accounts/src/backend/entities/customer-account.entity.js';
import { customerAccountFieldSetRegistration } from '../../../../packages/modules/customer_accounts/src/backend/forms/customer-account-field-set.js';
import { toCustomerAccountRecord } from '../../../../packages/modules/customer_accounts/src/backend/services/customer-account-ports.js';

/**
 * `specs/193-admin-form-extensions/` WP-E3, T048 and the `customer_accounts`
 * half of T088 (D-300.10 as amended by D-300.31, D-300.33, R-26.8): the writers
 * `customer_accounts` registers on the `customer_account` field set, held by the
 * platform's field-rule check on the real bus.
 *
 * Composed the way `composeModules` composes it: `customer_accounts`' writer
 * registration, hookable actions and buyer self-service actions, the form
 * `customers` declares over the set (FR-083, with its dependency check), and a
 * deployment override, sealed into a `FormRegistry` that the command-hook
 * registry consults on the real `CommandBus`. Every Command is
 * `customer_accounts`' own, its `run` included, on a stand-in `EntityManager`.
 *
 * The set invites `validation` and `writePermission` on every profile field
 * since T128 (D-300.54): the self-registrations are skipped as buyer
 * self-service when the storefront says so and bound when a system caller does
 * not, the invitation's flag reaches `customer_account.create`, and the
 * retention sweep's scrub, which `customer_accounts` declares an erasure, is
 * refused by no narrowed rule (constitution 4.7.0 XV) and still committed and
 * audited on the bus.
 */

const ORG_ID = '00000000-0000-4000-8000-000000193e41';
const ROLE_ID = '00000000-0000-4000-8000-000000193e42';
const CHANNEL = '00000000-0000-4000-8000-000000193e43';

/** The deployment keeps its accounts on its own domain. */
const EMAIL_DOMAIN: FieldOverride = {
  target: 'customer_account.email',
  validation: { pattern: '@acme\\.test$' },
  reason: 'Accounts are created for our own staff only.',
};

/** Only a holder of the deployment's own permission may change a customer's names. */
const NAMES_GUARDED: readonly FieldOverride[] = (['firstName', 'lastName'] as const).map((key) => ({
  target: `customer_account.${key}`,
  writePermission: 'acme:customer_names',
  validation: { pattern: '^[A-Z]' },
  reason: 'Names are corrected by the data team only.',
}));

type Row = Record<string, unknown>;

/** Enough of MikroORM's EntityManager for these Commands. */
class FakeEm {
  readonly rows: Row[] = [];
  committed: string[] = [];
  create<T extends object>(entity: new () => T, data: Partial<T>): T {
    return Object.assign(new entity(), data);
  }
  persist(row: Row): this {
    if (!this.rows.includes(row)) this.rows.push(row);
    return this;
  }
  async findOne(_entity: unknown, where: Row): Promise<Row | null> {
    return this.rows.find((row) => Object.entries(where).every(([key, value]) => (row[key] ?? null) === value)) ?? null;
  }
  async flush(): Promise<void> {}
  async transactional<T>(fn: (em: FakeEm) => Promise<T>): Promise<T> {
    return fn(this);
  }
  fork(): this {
    return this;
  }
}

function harness(
  options: {
    readonly overrides?: readonly FieldOverride[];
    /** `customers`' manifest dependencies, for the form it declares over the set (FR-083). */
    readonly customersDependsOn?: readonly string[];
  } = {},
) {
  const em = new FakeEm();
  const committed: string[] = [];
  let pending: string[] = [];
  const transactional = em.transactional.bind(em);
  em.transactional = async <T>(fn: (inner: FakeEm) => Promise<T>): Promise<T> => {
    pending = [];
    const result = await transactional(fn);
    committed.push(...pending);
    return result;
  };
  const audit = {
    recordWithin(_em: unknown, entry: { action: string }) {
      pending.push(entry.action);
      return {} as never;
    },
  } as unknown as AuditPort;
  const hookableActions = (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'customer_accounts', ...declaration }));
  const moduleDependencies = {
    customer_accounts: [],
    customers: [...(options.customersDependsOn ?? customersManifest.dependencies ?? [])],
    acme: ['customer_accounts'],
  };
  const set = CUSTOMER_ACCOUNT_FIELD_SET;

  // The real registration, its erasure included.
  const forms = new FormRegistry();
  forms.registerFieldSets('customer_accounts', [customerAccountFieldSetRegistration]);
  forms.seal({
    fieldSets: [{ moduleId: 'customer_accounts', set }],
    adminForms: (customersManifest.adminForms ?? []).map((form) => ({ moduleId: 'customers', form })),
    formOverrides: (options.overrides ?? [EMAIL_DOMAIN]).map((override) => ({ moduleId: 'acme', override })),
    inputControls: [],
    hookableActions,
    moduleDependencies,
    permissionCodes: ['acme:customer_names'],
    origins: { customer_accounts: 'core', customers: 'core', acme: 'deployment' },
    installedPackageNames: {},
  });
  const hooks = new CommandHookRegistry();
  hooks.seal({
    hookableActions,
    moduleDependencies,
    commandHookOrder: {},
    buyerSelfServiceActions: (manifest.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: 'customer_accounts', action })),
  });
  hooks.useFieldRuleCheck(forms);
  const orm = { em: { fork: () => em } } as unknown as MikroORM;
  const bus = new CommandBus(orm, audit, new EventBus<Record<string, EventBase>>(), { hooks, buyerSelfServiceGrants: GRANTS });
  return { bus, committed, em };
}

/**
 * `specs/189-command-middleware/` D-296.14 — the grants this module's
 * `registerModule` receives, minted by the registry the harness' bus binds against.
 */
const GRANTS = new BuyerSelfServiceGrantRegistry();
GRANTS.seal((manifest.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: 'customer_accounts', action })));
const grantOf = (action: string) => GRANTS.grant('customer_accounts', action);

/** `organizations`' provisioning seam, answering an organisation and writing nothing here. */
const provisioning: Pick<PersonalOrganizationProvisionApi, 'provisionFor' | 'assertMembershipAllowedWithin'> = {
  provisionFor: async () => ({ id: ORG_ID, administratorRoleId: ROLE_ID }) as never,
  // Issue #2146 — the personal-membership rule allows every write here.
  assertMembershipAllowedWithin: async () => undefined,
};

const toRecord = (row: CustomerAccount): CustomerAccountRecord => toCustomerAccountRecord(row, false);

async function create(email: string, buyerSelfService?: true): Promise<Command<CustomerAccountRecord>> {
  const prepared = await prepareCustomerAccountCreate(
    { email, password: 'a-long-password', firstName: 'Ada', lastName: 'Lovelace', ...(buyerSelfService ? { buyerSelfService } : {}) },
    // Issue #2146 — the personal-membership rule allows the create.
    { toRecord, hash: async () => 'hashed', personalMembership: () => provisioning, buyerSelfService: grantOf('customer_account.create') },
  );
  return prepared.command({ organizationId: ORG_ID, organizationRoleId: ROLE_ID });
}

const standalone = (email: string, options: { buyerSelfService?: true } = {}) =>
  makeRegisterStandaloneCommand(
    { personalOrganizations: provisioning },
    { email, firstName: 'Ada', lastName: 'Lovelace', passwordHash: 'hashed' },
    options.buyerSelfService ? { buyerSelfService: grantOf('customer_account.register_standalone') } : {},
  );

const social = (email: string) =>
  makeRegisterSocialCommand(
    { personalOrganizations: provisioning, buyerSelfService: grantOf('customer_account.register_social') },
    { customerAccountId: randomUUID(), email, passwordHash: 'hashed', salesChannelId: CHANNEL, preferredLanguage: null },
  );

function seed(em: FakeEm, email: string): CustomerAccount {
  const row = em.create(CustomerAccount, {
    id: randomUUID(),
    email,
    firstName: 'Ada',
    lastName: 'Lovelace',
    passwordHash: 'hashed',
    organizationId: ORG_ID,
    organizationRoleId: ROLE_ID,
    emailVerifiedAt: null,
    deletedAt: null,
    blockedAt: null,
    subtreeRollupEnabled: false,
    customFieldValues: {},
    createdAt: new Date('2026-11-28T00:00:00Z'),
    updatedAt: new Date('2026-11-28T00:00:00Z'),
  } as Partial<CustomerAccount>);
  em.persist(row as unknown as Row);
  return row;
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

const OUTSIDER = 'visitor@elsewhere.test';

describe('the customer page’s form, declared by customers over customer_accounts’ set (FR-083)', () => {
  it('composes: customers depends on the field set’s owner', () => {
    expect(customersManifest.adminForms?.map((form) => form.id)).toEqual(['customer_account.edit']);
    expect(() => harness({ overrides: [] })).not.toThrow();
  });

  it('is refused when the declaring module does not depend on the field set’s owner', () => {
    expect(() => harness({ overrides: [], customersDependsOn: [] })).toThrow(/form-owner-not-a-dependency/u);
  });
});

describe('the customer_account field set as it ships (T128, D-300.54)', () => {
  it('admits at composition a deployment rule on a field the erasure writes', () => {
    expect(() => harness()).not.toThrow();
    expect(() => harness({ overrides: [EMAIL_DOMAIN, ...NAMES_GUARDED] })).not.toThrow();
  });

  it('composes the real registration with no rule', () => {
    expect(() => harness({ overrides: [] })).not.toThrow();
  });

  it('still refuses a kind the profile fields do not invite', () => {
    expect(() =>
      harness({ overrides: [{ target: 'customer_account.lastName', requiredWhen: { field: 'firstName', op: 'isEmpty' }, reason: 'No.' }] }),
    ).toThrow(/override-not-accepted/u);
  });
});

describe('the retention sweep’s erasure under a rule (T128; constitution 4.7.0 XV)', () => {
  const rules = { overrides: [EMAIL_DOMAIN, ...NAMES_GUARDED] };

  it('is refused by no narrowed rule: validation and writePermission bind the profile edit, never the erasure', async () => {
    const h = harness(rules);
    const row = seed(h.em, 'ada@acme.test');
    // The same rules are in force: an operator without the permission cannot rename.
    const error = await refusal(
      as(operator, () => h.bus.run(makeUpdateCustomerAccountProfileCommand({ customerAccountId: row.id, patch: { firstName: 'Augusta' }, toRecord }))),
    );
    expect(error).toMatchObject({ statusCode: 403, code: 'FIELD_WRITE_FORBIDDEN' });

    // The scrub writes an e-mail outside the domain and both names, under the sweep's system scope.
    const outcome = await as(anonymous, () => h.bus.run(makeAnonymizeCustomerAccountCommand({ customerAccountId: row.id })));
    expect(outcome.transitioned).toBe(true);
    expect(row.email).toBe(`deleted+${row.id}@anonymized.invalid`);
    expect([row.firstName, row.lastName]).toEqual([ANONYMIZED_CUSTOMER_NAME, ANONYMIZED_CUSTOMER_NAME]);
    // Still a Command Bus write, audited (XIII).
    expect(h.committed).toEqual(['customer_account.anonymized']);
  });

  it('is refused by none under an operator either', async () => {
    const h = harness(rules);
    const row = seed(h.em, 'ada@acme.test');
    await as(operator, () => h.bus.run(makeAnonymizeCustomerAccountCommand({ customerAccountId: row.id })));
    expect(h.committed).toEqual(['customer_account.anonymized']);
  });
});

describe('the self-registrations under a rule (D-300.33, R-26.8)', () => {
  it('skips the storefront’s standalone registration, which its caller declares buyer self-service', async () => {
    const h = harness();
    await as(anonymous, () => h.bus.run(standalone(OUTSIDER, { buyerSelfService: true })));
    expect(h.committed).toEqual(['customer_account.register_standalone']);
  });

  it('binds a system createStandalone that does not declare it (fail closed)', async () => {
    const h = harness();
    const error = await refusal(as(anonymous, () => h.bus.run(standalone(OUTSIDER))));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(error.details).toEqual([expect.objectContaining({ path: 'email', code: 'pattern' })]);
    expect(h.committed).toEqual([]);
  });

  it('binds the registration under an operator, whatever its flag says', async () => {
    const h = harness();
    const error = await refusal(as(operator, () => h.bus.run(standalone(OUTSIDER, { buyerSelfService: true }))));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
  });

  it('lets a registration that keeps the rule through', async () => {
    const h = harness();
    await as(anonymous, () => h.bus.run(standalone('ada@acme.test')));
    expect(h.committed).toEqual(['customer_account.register_standalone']);
  });

  it('skips the federated sign-in, which always declares buyer self-service', async () => {
    const h = harness();
    await as(anonymous, () => h.bus.run(social(OUTSIDER)));
    expect(h.committed).toEqual(['customer_account.register_social']);
  });
});

describe('the account create and the profile edit under a rule (T088, D-300.10)', () => {
  it('skips the invitation acceptance: the caller’s flag reaches customer_account.create', async () => {
    const h = harness();
    await as(anonymous, async () => h.bus.run(await create(OUTSIDER, true)));
    expect(h.committed).toEqual(['customer_account.create']);
  });

  it('binds an anonymous create that does not declare it', async () => {
    const h = harness();
    const command = await create(OUTSIDER);
    const error = await refusal(as(anonymous, () => h.bus.run(command)));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
  });

  it('binds the operator’s member create', async () => {
    const h = harness();
    const command = await create(OUTSIDER);
    const error = await refusal(as(operator, () => h.bus.run(command)));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(h.committed).toEqual([]);
  });

  it('binds the operator’s profile edit that changes the e-mail', async () => {
    const h = harness();
    const row = seed(h.em, 'ada@acme.test');
    const error = await refusal(
      as(operator, () =>
        h.bus.run(makeUpdateCustomerAccountProfileCommand({ customerAccountId: row.id, patch: { email: OUTSIDER }, toRecord })),
      ),
    );
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
  });

  it('never holds a profile edit to a field it did not change (D-300.11)', async () => {
    const h = harness();
    const row = seed(h.em, OUTSIDER);
    await as(operator, () =>
      h.bus.run(makeUpdateCustomerAccountProfileCommand({ customerAccountId: row.id, patch: { firstName: 'Augusta' }, toRecord })),
    );
    expect(h.committed).toEqual(['customer_account.update_profile']);
  });

  it('never holds the custom-field edit, which writes no field of the set', async () => {
    const h = harness();
    const row = seed(h.em, OUTSIDER);
    await as(operator, () =>
      h.bus.run(
        makeSetCustomerCustomFieldValuesCommand({ customerAccountId: row.id, merge: async () => ({ tier: 'gold' }), toRecord }),
      ),
    );
    expect(h.committed).toEqual(['customer.custom_fields.update']);
  });
});
