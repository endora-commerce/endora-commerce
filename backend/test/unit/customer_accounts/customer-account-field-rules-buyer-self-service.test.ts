import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { MikroORM } from '@mikro-orm/postgresql';
import {
  CUSTOMER_ACCOUNT_FIELD_SET,
  ERROR_CODES,
  type BuyerSelfServiceCallGrant,
  type CustomerAccountRecord,
  type FieldOverride,
} from '@endora-commerce/contracts';
import { CommandBus, type Command } from '@endora-commerce/platform/commands';
import { BuyerSelfServiceGrantRegistry, CommandHookRegistry, ErasureGrantRegistry, FormRegistry } from '@endora-commerce/platform/composition';
import { sealedBuyerSelfServiceCallGrants } from '@endora-commerce/test-kit/command-hooks';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { runWithTenantContext, type TenantContext } from '../../../src/tenancy/tenant-context.js';

import { manifest } from '../../../../packages/modules/customer_accounts/src/manifest.js';
import { manifest as customersManifest } from '../../../../packages/modules/customers/src/manifest.js';
import { manifest as organizationsManifest } from '../../../../packages/modules/organizations/src/manifest.js';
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
import { CustomerAccountCommandService } from '../../../../packages/modules/customer_accounts/src/backend/services/customer-account-command-port.js';
import { CustomerRegistrationService } from '../../../../packages/modules/customers/src/backend/services/customer-registration-service.js';
import { Organization } from '../../../../packages/modules/organizations/src/backend/entities/organization.entity.js';
import { OrganizationInvitation } from '../../../../packages/modules/organizations/src/backend/entities/organization-invitation.entity.js';
import { InvitationService } from '../../../../packages/modules/organizations/src/backend/services/invitation-service.js';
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
 * not — held, since D-300.96 (issue #2023), by their child
 * `customer_account.create`, which inherits the claim — the invitation's flag
 * reaches `customer_account.create`, and the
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
  /** The account's open reset links: none here. */
  async find(): Promise<never[]> {
    return [];
  }
  async flush(): Promise<void> {}
  /** The scrub deletes the account's communication consents; this fixture has none. */
  async nativeDelete(): Promise<number> {
    return 0;
  }
  /** Issue #3627 — the account's value store writes and deletes in SQL; it has no row here. */
  async execute(): Promise<Row[]> {
    return [];
  }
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
  const forms = new FormRegistry({ permissionChecker: () => undefined });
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
    { email, password: 'a-long-password', firstName: 'Ada', lastName: 'Lovelace' },
    // Issue #2146 — the personal-membership rule allows the create. 189
    // D-296.15 — the factory carries the grant it is handed; the port hands it
    // only for a checked caller claim.
    {
      toRecord,
      hash: async () => 'hashed',
      personalMembership: () => provisioning,
      ...(buyerSelfService ? { buyerSelfService: grantOf('customer_account.create') } : {}),
    },
  );
  return prepared.command({ organizationId: ORG_ID, organizationRoleId: ROLE_ID });
}

/**
 * Issue #2023 (D-300.96) — a self-registration runs the account's
 * `customer_account.create` as its child, prepared with no grant of its own:
 * the child is the field-set writer, and inherits the root's claim.
 */
const prepareChild = (email: string, firstName: string, lastName: string, options: { readonly passwordChosen?: boolean } = {}) =>
  prepareCustomerAccountCreate(
    { email, password: 'a-long-password', firstName, lastName },
    { toRecord, hash: async () => 'hashed', personalMembership: () => provisioning },
    options,
  );

const standalone = async (email: string, options: { buyerSelfService?: true } = {}) =>
  makeRegisterStandaloneCommand(
    { personalOrganizations: provisioning },
    { email, firstName: 'Ada', lastName: 'Lovelace', account: await prepareChild(email, 'Ada', 'Lovelace') },
    options.buyerSelfService ? { buyerSelfService: grantOf('customer_account.register_standalone') } : {},
  );

const social = async (email: string) =>
  makeRegisterSocialCommand(
    { personalOrganizations: provisioning, buyerSelfService: grantOf('customer_account.register_social') },
    { account: await prepareChild(email, '', '', { passwordChosen: false }), email, salesChannelId: CHANNEL },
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

describe('the self-registrations under a rule, held by their child customer_account.create (D-300.96)', () => {
  it('skips the storefront’s standalone registration, which its caller declares buyer self-service', async () => {
    const h = harness();
    const command = await standalone(OUTSIDER, { buyerSelfService: true });
    await as(anonymous, () => h.bus.run(command));
    // The child `customer_account.create` is the writer; it inherits the claim.
    expect(h.committed).toEqual(['customer_account.create', 'customer_account.register_standalone']);
  });

  it('binds a system createStandalone that does not declare it (fail closed)', async () => {
    const h = harness();
    const command = await standalone(OUTSIDER);
    // Refused by the child `customer_account.create`'s check, which rolls the registration back.
    const error = await refusal(as(anonymous, () => h.bus.run(command)));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(error.details).toEqual([expect.objectContaining({ path: 'email', code: 'pattern' })]);
    expect(h.committed).toEqual([]);
  });

  it('binds the registration under an operator, whatever its flag says', async () => {
    const h = harness();
    const command = await standalone(OUTSIDER, { buyerSelfService: true });
    const error = await refusal(as(operator, () => h.bus.run(command)));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
  });

  it('lets a registration that keeps the rule through', async () => {
    const h = harness();
    const command = await standalone('ada@acme.test');
    await as(anonymous, () => h.bus.run(command));
    expect(h.committed).toEqual(['customer_account.create', 'customer_account.register_standalone']);
  });

  it('skips the federated sign-in, which always declares buyer self-service', async () => {
    const h = harness();
    const command = await social(OUTSIDER);
    await as(anonymous, () => h.bus.run(command));
    expect(h.committed).toEqual(['customer_account.create', 'customer_account.register_social']);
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

/**
 * `specs/189-command-middleware/` D-296.15, FR-067 (issue #2207): the port's
 * `buyerSelfService` option is the caller's grant, minted for a module whose
 * manifest lists the action in `buyerSelfServiceCalls`. The port checks it
 * before anything is built and then puts the owner's own grant on the Command;
 * anything else is refused `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND` with
 * nothing hashed, run, written or audited.
 */
describe("customerAccountCommandPort's buyer-self-service option under a rule (189 D-296.15, FR-067)", () => {
  const CALLS = sealedBuyerSelfServiceCallGrants({
    owners: (manifest.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: 'customer_accounts', action })),
    // The real callers, from their real manifests.
    calls: [
      ...(customersManifest.buyerSelfServiceCalls ?? []).map((action) => ({ moduleId: 'customers', action })),
      ...(organizationsManifest.buyerSelfServiceCalls ?? []).map((action) => ({ moduleId: 'organizations', action })),
    ],
  });

  function port(h: ReturnType<typeof harness>, checks: 'wired' | 'absent' = 'wired') {
    const ran: Command<unknown>[] = [];
    let hashed = 0;
    const service = new CustomerAccountCommandService({
      commandBus: {
        run: <T>(command: Command<T>) => {
          ran.push(command as Command<unknown>);
          return h.bus.run(command);
        },
      },
      emFactory: () => h.em as never,
      twoFactorEnrolments: {} as never,
      organizationFacts: {} as never,
      personalOrganizations: provisioning,
      sessions: { destroyAllForCustomer: async () => undefined },
      afterCommit: async (fn) => fn(),
      buyerSelfServiceGrants: {
        create: grantOf('customer_account.create'),
        registerStandalone: grantOf('customer_account.register_standalone'),
      },
      ...(checks === 'wired'
        ? {
            buyerSelfServiceCallChecks: {
              create: CALLS.checkOf('customer_account.create'),
              registerStandalone: CALLS.checkOf('customer_account.register_standalone'),
            },
          }
        : {}),
      hash: async () => {
        hashed += 1;
        return 'hashed';
      },
    });
    return { service, ran, hashed: () => hashed };
  }

  const visitor = { email: OUTSIDER, password: 'a-long-password', firstName: 'Ada', lastName: 'Lovelace' };
  const invitee = { ...visitor, organizationId: ORG_ID, organizationRoleId: ROLE_ID, emailVerified: true };

  it("the manifests list the two calls, and customers' and organizations' only", () => {
    expect(customersManifest.buyerSelfServiceCalls).toEqual(['customer_account.register_standalone']);
    expect(organizationsManifest.buyerSelfServiceCalls).toEqual(['customer_account.create']);
  });

  it("passes customers' registration grant, and the Command carries the owner's own grant past the rule", async () => {
    const h = harness();
    const p = port(h);
    const registration = CALLS.grantOf('customers', 'customer_account.register_standalone');
    await as(anonymous, () => p.service.createStandalone(visitor, { buyerSelfService: registration }));
    expect(h.committed).toEqual(['customer_account.create', 'customer_account.register_standalone']);
    expect(p.ran).toHaveLength(1);
    expect(p.ran[0]!.buyerSelfService).toBe(grantOf('customer_account.register_standalone'));
  });

  it("passes organizations' invitation grant on create, and the Command carries the owner's own grant past the rule", async () => {
    const h = harness();
    const p = port(h);
    await as(anonymous, () => p.service.create(invitee, { buyerSelfService: CALLS.grantOf('organizations', 'customer_account.create') }));
    expect(h.committed).toEqual(['customer_account.create']);
    expect(p.ran[0]!.buyerSelfService).toBe(grantOf('customer_account.create'));
  });

  it.each(['createStandalone', 'create'] as const)('binds the field rules on %s when no option is passed', async (method) => {
    const h = harness();
    const p = port(h);
    const call = method === 'create' ? () => p.service.create(invitee) : () => p.service.createStandalone(visitor);
    expect(await refusal(as(anonymous, call))).toMatchObject({ code: 'FIELD_RULE_VIOLATION' });
    expect(h.committed).toEqual([]);
    expect(p.ran.map((command) => command.buyerSelfService)).toEqual([undefined]);
  });

  /** Every claim the port must refuse; the action is the one the claim is offered for. */
  function forgeries(action: 'customer_account.register_standalone' | 'customer_account.create'): readonly [string, unknown][] {
    const erasures = new ErasureGrantRegistry();
    erasures.seal([{ moduleId: 'customer_accounts', action }]);
    const elsewhere = sealedBuyerSelfServiceCallGrants({
      owners: [{ moduleId: 'customer_accounts', action }],
      calls: [{ moduleId: 'customers', action }],
    });
    const rightCaller = action === 'customer_account.create' ? 'organizations' : 'customers';
    const otherAction = action === 'customer_account.create' ? 'customer_account.register_standalone' : 'customer_account.create';
    const otherCaller = rightCaller === 'customers' ? 'organizations' : 'customers';
    return [
      // The pre-0.114.0 option, cast past the type that no longer takes it.
      ['a bare `true`', true],
      ['a copy of the right shape', { ...CALLS.grantOf(rightCaller, action) }],
      ["the owner's own grant", grantOf(action)],
      ['an erasure grant', erasures.grant('customer_accounts', action)],
      ['a caller grant for another action', CALLS.grantOf(otherCaller, otherAction)],
      ['a caller grant another composition minted', elsewhere.grantOf('customers', action)],
    ];
  }

  it.each(forgeries('customer_account.register_standalone'))(
    'refuses %s on createStandalone before anything is built, written or audited',
    async (_label, claim) => {
      const h = harness();
      const p = port(h);
      const error = await refusal(
        as(anonymous, () => p.service.createStandalone(visitor, { buyerSelfService: claim as BuyerSelfServiceCallGrant })),
      );
      expect(error).toMatchObject({ statusCode: 500, code: ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND });
      expect(p.ran).toEqual([]);
      expect(p.hashed()).toBe(0);
      expect(h.committed).toEqual([]);
      expect(h.em.rows).toEqual([]);
    },
  );

  it.each(forgeries('customer_account.create'))('refuses %s on create the same way', async (_label, claim) => {
    const h = harness();
    const p = port(h);
    const error = await refusal(as(anonymous, () => p.service.create(invitee, { buyerSelfService: claim as BuyerSelfServiceCallGrant })));
    expect(error).toMatchObject({ statusCode: 500, code: ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND });
    expect(p.ran).toEqual([]);
    expect(p.hashed()).toBe(0);
    expect(h.committed).toEqual([]);
    expect(h.em.rows).toEqual([]);
  });

  it("runs customers' storefront registration past the rule, through the real port", async () => {
    const h = harness();
    const p = port(h);
    const registration = new CustomerRegistrationService({
      accounts: p.service,
      sessionService: { createSession: async () => ({ cookieValue: 'cookie', expiresAt: new Date() }) } as never,
      resolveAllowRegistrationWithoutOrganization: async () => true,
      buyerSelfService: CALLS.grantOf('customers', 'customer_account.register_standalone'),
    });
    const result = await as(anonymous, () => registration.registerStandalone(visitor));
    expect(result.customerAccount.email).toBe(OUTSIDER);
    expect(h.committed).toEqual(['customer_account.create', 'customer_account.register_standalone']);
  });

  it("runs organizations' invitation acceptance past the rule, through the real port", async () => {
    const h = harness();
    const p = port(h);
    const token = 'invitation-token-2207';
    const { createHash } = await import('node:crypto');
    const invitation = {
      id: '00000000-0000-4000-8000-000000002207',
      organizationId: ORG_ID,
      email: OUTSIDER,
      organizationRoleId: ROLE_ID,
      tokenHash: createHash('sha256').update(token, 'utf8').digest('hex'),
      consumedAt: null,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    };
    // The invitation's own rows are `organizations`'; the account is written on the harness' bus.
    const invitations = {
      findOne: async (entity: unknown) => (entity === OrganizationInvitation ? invitation : entity === Organization ? { id: ORG_ID } : null),
      flush: async () => undefined,
    };
    const acceptance = new InvitationService({
      emFactory: () => invitations as never,
      // Issue #2470 — the consumption is `organizations`' own Command, run on the
      // same bus once the account is written; the harness' one-table fake em
      // holds the invitation only from then, so the e-mail check does not see it.
      commandBus: {
        run: async <T>(command: Command<T>): Promise<T> => {
          if (command.action === 'organization.invite_accept') h.em.persist(invitation as never);
          return h.bus.run(command);
        },
      },
      accounts: { read: { findByEmail: async () => null } as never, write: p.service },
      buyerSelfService: CALLS.grantOf('organizations', 'customer_account.create'),
    });
    await as(anonymous, () => acceptance.acceptByToken(token, { password: 'a-long-password', firstName: 'Ada', lastName: 'Lovelace' }));
    expect(h.committed).toEqual(['customer_account.create', 'organization.invite_accept']);
    expect(invitation.consumedAt).not.toBeNull();
  });

  it('refuses even a real grant when the port holds no check: it cannot prove the claim', async () => {
    const h = harness();
    const p = port(h, 'absent');
    const registration = CALLS.grantOf('customers', 'customer_account.register_standalone');
    const error = await refusal(as(anonymous, () => p.service.createStandalone(visitor, { buyerSelfService: registration })));
    expect(error).toMatchObject({ statusCode: 500, code: ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND });
    expect(h.committed).toEqual([]);
  });
});
