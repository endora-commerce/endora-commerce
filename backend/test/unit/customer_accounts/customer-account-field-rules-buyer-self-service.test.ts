import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { MikroORM } from '@mikro-orm/postgresql';
import {
  CUSTOMER_ACCOUNT_FIELD_SET,
  type CustomerAccountRecord,
  type FieldOverride,
  type FieldSetDeclaration,
} from '@endora-commerce/contracts';
import { CommandBus, type Command } from '@endora-commerce/platform/commands';
import { CommandHookRegistry, FormRegistry } from '@endora-commerce/platform/composition';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { runWithTenantContext, type TenantContext } from '../../../src/tenancy/tenant-context.js';

import { manifest } from '../../../../packages/modules/customer_accounts/src/manifest.js';
import { manifest as customersManifest } from '../../../../packages/modules/customers/src/manifest.js';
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
 * **The field set invites no server-enforced kind today** (the erasure writes
 * every field of it, D-300.32), and the first case proves composition refuses
 * such a rule. The rest seal a widened copy — the same keys, inviting
 * `validation` — over the **real** registration, to prove what each writer does
 * once #2039 lets the set invite one: the self-registrations are skipped as
 * buyer self-service when the storefront says so and bound when a system
 * caller does not, and the invitation's flag reaches `customer_account.create`.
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

/** What the set would be if it invited `validation` on every field. */
const WIDENED: FieldSetDeclaration = {
  ...CUSTOMER_ACCOUNT_FIELD_SET,
  fields: CUSTOMER_ACCOUNT_FIELD_SET.fields.map((field) => ({ ...field, accepts: [...field.accepts, 'validation'] })),
};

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
    readonly set?: FieldSetDeclaration;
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
  const set = options.set ?? CUSTOMER_ACCOUNT_FIELD_SET;

  const forms = new FormRegistry();
  forms.registerFieldSets('customer_accounts', [{ ...customerAccountFieldSetRegistration, set }]);
  forms.seal({
    fieldSets: [{ moduleId: 'customer_accounts', set }],
    adminForms: (customersManifest.adminForms ?? []).map((form) => ({ moduleId: 'customers', form })),
    formOverrides: (options.overrides ?? [EMAIL_DOMAIN]).map((override) => ({ moduleId: 'acme', override })),
    inputControls: [],
    hookableActions,
    moduleDependencies,
    permissionCodes: [],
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
  const bus = new CommandBus(orm, audit, new EventBus<Record<string, EventBase>>(), { hooks });
  return { bus, committed, em };
}

/** `organizations`' provisioning seam, answering an organisation and writing nothing here. */
const provisioning: PersonalOrganizationProvisionApi = {
  provisionFor: async () => ({ id: ORG_ID, administratorRoleId: ROLE_ID }) as never,
};

const toRecord = (row: CustomerAccount): CustomerAccountRecord => toCustomerAccountRecord(row, false);

async function create(email: string, buyerSelfService?: true): Promise<Command<CustomerAccountRecord>> {
  const prepared = await prepareCustomerAccountCreate(
    { email, password: 'a-long-password', firstName: 'Ada', lastName: 'Lovelace', ...(buyerSelfService ? { buyerSelfService } : {}) },
    { toRecord, hash: async () => 'hashed' },
  );
  return prepared.command({ organizationId: ORG_ID, organizationRoleId: ROLE_ID });
}

const standalone = (email: string, options: { buyerSelfService?: true } = {}) =>
  makeRegisterStandaloneCommand(
    { personalOrganizations: provisioning },
    { email, firstName: 'Ada', lastName: 'Lovelace', passwordHash: 'hashed' },
    options,
  );

const social = (email: string) =>
  makeRegisterSocialCommand(
    { personalOrganizations: provisioning },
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

describe('the customer_account field set as it ships (I-5, D-300.32)', () => {
  it('refuses at composition a deployment rule on a field the erasure writes', () => {
    expect(() => harness()).toThrow(/override-not-accepted|not accepted/u);
  });

  it('composes the real registration with no rule', () => {
    expect(() => harness({ overrides: [] })).not.toThrow();
  });
});

describe('the self-registrations under a rule (D-300.33, R-26.8)', () => {
  it('skips the storefront’s standalone registration, which its caller declares buyer self-service', async () => {
    const h = harness({ set: WIDENED });
    await as(anonymous, () => h.bus.run(standalone(OUTSIDER, { buyerSelfService: true })));
    expect(h.committed).toEqual(['customer_account.register_standalone']);
  });

  it('binds a system createStandalone that does not declare it (fail closed)', async () => {
    const h = harness({ set: WIDENED });
    const error = await refusal(as(anonymous, () => h.bus.run(standalone(OUTSIDER))));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(error.details).toEqual([expect.objectContaining({ path: 'email', code: 'pattern' })]);
    expect(h.committed).toEqual([]);
  });

  it('binds the registration under an operator, whatever its flag says', async () => {
    const h = harness({ set: WIDENED });
    const error = await refusal(as(operator, () => h.bus.run(standalone(OUTSIDER, { buyerSelfService: true }))));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
  });

  it('lets a registration that keeps the rule through', async () => {
    const h = harness({ set: WIDENED });
    await as(anonymous, () => h.bus.run(standalone('ada@acme.test')));
    expect(h.committed).toEqual(['customer_account.register_standalone']);
  });

  it('skips the federated sign-in, which always declares buyer self-service', async () => {
    const h = harness({ set: WIDENED });
    await as(anonymous, () => h.bus.run(social(OUTSIDER)));
    expect(h.committed).toEqual(['customer_account.register_social']);
  });
});

describe('the account create and the profile edit under a rule (T088, D-300.10)', () => {
  it('skips the invitation acceptance: the caller’s flag reaches customer_account.create', async () => {
    const h = harness({ set: WIDENED });
    await as(anonymous, async () => h.bus.run(await create(OUTSIDER, true)));
    expect(h.committed).toEqual(['customer_account.create']);
  });

  it('binds an anonymous create that does not declare it', async () => {
    const h = harness({ set: WIDENED });
    const command = await create(OUTSIDER);
    const error = await refusal(as(anonymous, () => h.bus.run(command)));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
  });

  it('binds the operator’s member create', async () => {
    const h = harness({ set: WIDENED });
    const command = await create(OUTSIDER);
    const error = await refusal(as(operator, () => h.bus.run(command)));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(h.committed).toEqual([]);
  });

  it('binds the operator’s profile edit that changes the e-mail', async () => {
    const h = harness({ set: WIDENED });
    const row = seed(h.em, 'ada@acme.test');
    const error = await refusal(
      as(operator, () =>
        h.bus.run(makeUpdateCustomerAccountProfileCommand({ customerAccountId: row.id, patch: { email: OUTSIDER }, toRecord })),
      ),
    );
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
  });

  it('never holds a profile edit to a field it did not change (D-300.11)', async () => {
    const h = harness({ set: WIDENED });
    const row = seed(h.em, OUTSIDER);
    await as(operator, () =>
      h.bus.run(makeUpdateCustomerAccountProfileCommand({ customerAccountId: row.id, patch: { firstName: 'Augusta' }, toRecord })),
    );
    expect(h.committed).toEqual(['customer_account.update_profile']);
  });

  it('never holds the custom-field edit, which writes no field of the set', async () => {
    const h = harness({ set: WIDENED });
    const row = seed(h.em, OUTSIDER);
    await as(operator, () =>
      h.bus.run(
        makeSetCustomerCustomFieldValuesCommand({ customerAccountId: row.id, merge: async () => ({ tier: 'gold' }), toRecord }),
      ),
    );
    expect(h.committed).toEqual(['customer.custom_fields.update']);
  });
});
