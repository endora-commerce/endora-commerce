/**
 * `specs/193-admin-form-extensions/` WP-E3, T048 (FR-003, FR-041, FR-081,
 * I-5; `contracts/field-rules.md` §2; D-300.10, D-300.31, D-300.33).
 *
 * The customer-account field set agrees with the account's admin create and
 * profile bodies, and every writer `customer_accounts` registers with
 * `ctx.fieldSets` is proven by its own Command: the Command is that action's,
 * supplies hook data, and the writer's projection of that hook data returns
 * every key it claims to write. The two registrations are rule-check-only
 * writers (D-300.33): skipped as buyer self-service when the storefront says
 * so, bound when a system caller does not — the rule check itself is proven on
 * the real bus in `backend/test/unit/customer_accounts/`.
 */
import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_ACCOUNT_FIELD_SET,
  CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS,
  adminDirectMemberToRoleRequestSchema,
  adminPatchMemberProfileRequestSchema,
  type CustomerAccountRecord,
} from '@endora-commerce/contracts';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { sealedBuyerSelfServiceGrants } from '@endora-commerce/test-kit/command-hooks';
import { expectFieldSetMatchesSchemas, expectFieldSetWriters } from '@endora-commerce/test-kit/forms';
import { manifest } from '../../manifest.js';
import { makeAnonymizeCustomerAccountCommand } from '../commands/customer-account-anonymize.command.js';
import { prepareCustomerAccountCreate } from '../commands/customer-account-create.command.js';
import { makeSetCustomerCustomFieldValuesCommand } from '../commands/customer-account-lifecycle.commands.js';
import { makeUpdateCustomerAccountProfileCommand } from '../commands/customer-account-profile.commands.js';
import { makeRegisterSocialCommand } from '../commands/customer-account-register-social.command.js';
import { makeRegisterStandaloneCommand } from '../commands/customer-account-register-standalone.command.js';
import {
  CUSTOMER_ACCOUNT_REGISTER_SOCIAL_RULE_CHECK,
  CUSTOMER_ACCOUNT_REGISTER_STANDALONE_RULE_CHECK,
} from '../commands/customer-account-registration.rule-check.js';
import type { CustomerAccount } from '../entities/customer-account.entity.js';
import { toCustomerAccountRecord } from '../services/customer-account-ports.js';
import { customerAccountFieldSetRegistration } from './customer-account-field-set.js';

const ACCOUNT_ID = '00000000-0000-4000-8000-000000193e31';
const ORG_ID = '00000000-0000-4000-8000-000000193e32';
const ROLE_ID = '00000000-0000-4000-8000-000000193e33';
const CHANNEL = '00000000-0000-4000-8000-000000193e34';

function account(): CustomerAccount {
  return {
    id: ACCOUNT_ID,
    organizationId: ORG_ID,
    organizationRoleId: ROLE_ID,
    email: 'ada@example.test',
    firstName: 'Ada',
    lastName: 'Lovelace',
    passwordHash: 'hashed',
    emailVerifiedAt: null,
    customFieldValues: {},
    customerGroupId: null,
    subtreeRollupEnabled: false,
    blockedAt: null,
    deletedAt: null,
    createdAt: new Date('2026-11-28T00:00:00Z'),
    updatedAt: new Date('2026-11-28T00:00:00Z'),
  } as unknown as CustomerAccount;
}

const toRecord = (row: CustomerAccount): CustomerAccountRecord => toCustomerAccountRecord(row, false);
const provisioning = {} as PersonalOrganizationProvisionApi;

// `specs/189-command-middleware/` D-296.14 — the grants `registerModule` would receive.
const GRANTS = sealedBuyerSelfServiceGrants((manifest.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: 'customer_accounts', action })));

async function createCommand(buyerSelfService?: true, grant: boolean = true) {
  const prepared = await prepareCustomerAccountCreate(
    { email: 'ada@example.test', password: 'a-long-password', firstName: 'Ada', lastName: 'Lovelace', ...(buyerSelfService ? { buyerSelfService } : {}) },
    // Issue #2146 — the personal-membership rule allows the create.
    {
      toRecord,
      hash: async () => 'hashed',
      personalMembership: () => ({ assertMembershipAllowedWithin: async () => undefined }),
      ...(grant ? { buyerSelfService: GRANTS.grantOf('customer_account.create') } : {}),
    },
  );
  return prepared.command({ organizationId: ORG_ID, organizationRoleId: ROLE_ID });
}

function standalone(options: { buyerSelfService?: true } = {}) {
  return makeRegisterStandaloneCommand(
    { personalOrganizations: provisioning },
    { email: 'ada@example.test', firstName: 'Ada', lastName: 'Lovelace', passwordHash: 'hashed' },
    options.buyerSelfService ? { buyerSelfService: GRANTS.grantOf('customer_account.register_standalone') } : {},
  );
}

function social() {
  return makeRegisterSocialCommand(
    { personalOrganizations: provisioning, buyerSelfService: GRANTS.grantOf('customer_account.register_social') },
    { customerAccountId: ACCOUNT_ID, email: 'ada@example.test', passwordHash: 'hashed', salesChannelId: CHANNEL, preferredLanguage: null },
  );
}

const writer = (action: string) => customerAccountFieldSetRegistration.writers.find((candidate) => candidate.on.action === action)!;
const hookable = new Set((manifest.hookableActions ?? []).map((declaration) => declaration.action));

describe('CUSTOMER_ACCOUNT_FIELD_SET agrees with the account’s admin write bodies (FR-003)', () => {
  it('matches the member create and the member profile edit', () => {
    expectFieldSetMatchesSchemas(CUSTOMER_ACCOUNT_FIELD_SET, {
      create: adminDirectMemberToRoleRequestSchema,
      update: adminPatchMemberProfileRequestSchema,
    });
  });
});

describe('the writers customer_accounts registers (T048, I-5)', () => {
  it('lists every bus write of a field of the set as a writer, except the erasure (D-300.54)', () => {
    expect(customerAccountFieldSetRegistration.set).toBe(CUSTOMER_ACCOUNT_FIELD_SET);
    expect(customerAccountFieldSetRegistration.writers.map((candidate) => candidate.on.action).sort()).toEqual([
      'customer.custom_fields.update',
      'customer_account.create',
      'customer_account.register_social',
      'customer_account.register_standalone',
      'customer_account.update_profile',
    ]);
  });

  it('declares the retention sweep’s anonymisation an erasure, the Command’s own action (T128, constitution 4.7.0 XV)', () => {
    const command = makeAnonymizeCustomerAccountCommand({ customerAccountId: ACCOUNT_ID });
    expect(customerAccountFieldSetRegistration.erasures).toEqual([{ action: command.action, objectType: command.objectType }]);
    expect(command.action).toBe('customer_account.anonymized');
    // Never a writer as well: a deployment's rule would then refuse it.
    const writers = new Set(customerAccountFieldSetRegistration.writers.map((candidate) => candidate.on.action));
    expect(writers.has(command.action)).toBe(false);
  });

  it('projects what each writer writes, from its own Command', async () => {
    expectFieldSetWriters(customerAccountFieldSetRegistration, {
      'customer_account.create': { command: await createCommand(), result: toRecord(account()) },
      'customer_account.update_profile': {
        command: makeUpdateCustomerAccountProfileCommand({ customerAccountId: ACCOUNT_ID, patch: { firstName: 'Ada' }, toRecord }),
        result: account(),
      },
      'customer.custom_fields.update': {
        command: makeSetCustomerCustomFieldValuesCommand({ customerAccountId: ACCOUNT_ID, merge: async (current) => current, toRecord }),
        result: account(),
      },
      'customer_account.register_standalone': { command: standalone({ buyerSelfService: true }), result: account() },
      'customer_account.register_social': { command: social(), result: { id: ACCOUNT_ID, organizationId: ORG_ID } },
    });
  });

  it('registers the three hookable writes on the refs the manifest declares', () => {
    expect(writer('customer_account.create').on).toBe(CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS.create);
    expect(writer('customer_account.update_profile').on).toBe(CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS.updateProfile);
    expect(writer('customer.custom_fields.update').on).toBe(CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS.customFieldsUpdate);
    for (const candidate of customerAccountFieldSetRegistration.writers) {
      if (candidate.ruleCheckOnly === true) continue;
      expect(hookable.has(candidate.on.action), candidate.on.action).toBe(true);
    }
  });

  it('registers both registrations as rule-check-only creates that no module may hook (D-300.33)', () => {
    for (const [action, ref] of [
      ['customer_account.register_standalone', CUSTOMER_ACCOUNT_REGISTER_STANDALONE_RULE_CHECK],
      ['customer_account.register_social', CUSTOMER_ACCOUNT_REGISTER_SOCIAL_RULE_CHECK],
    ] as const) {
      const registration = writer(action);
      expect(registration.on).toBe(ref);
      expect(registration.ruleCheckOnly, action).toBe(true);
      expect(registration.mode, action).toBe('create');
      expect([...registration.writes].sort(), action).toEqual(['email', 'firstName', 'lastName']);
      expect(hookable.has(action), action).toBe(false);
    }
  });

  it('projects a registration’s profile as the record it wrote, with no before-state', () => {
    expect(writer('customer_account.register_standalone').project(standalone().hookData!(account()))).toEqual({
      before: null,
      after: { email: 'ada@example.test', firstName: 'Ada', lastName: 'Lovelace' },
    });
    // A federated sign-in carries no name: the account is written with empty
    // ones, and the projection says so rather than leaving them out.
    expect(writer('customer_account.register_social').project(social().hookData!({ id: ACCOUNT_ID, organizationId: ORG_ID }))).toEqual({
      before: null,
      after: { email: 'ada@example.test', firstName: '', lastName: '' },
    });
  });

  it('names only the profile fields a profile edit changed', () => {
    expect(
      writer('customer_account.update_profile').project({
        customerAccount: toRecord(account()),
        changedFields: ['emailVerifiedAt', 'firstName'],
        changedCustomFields: [],
      }),
    ).toEqual({ after: { email: 'ada@example.test', firstName: 'Ada', lastName: 'Lovelace' }, changed: ['firstName'] });
  });

  it('holds no field on the custom-field edit, which writes the custom-field bag only: a slot may still ride on it', () => {
    const customFields = writer('customer.custom_fields.update');
    expect(customFields.writes).toEqual([]);
    expect(customFields.project({ customerAccount: toRecord(account()), changedFields: [], changedCustomFields: ['tier'] })).toEqual({
      after: {},
      changed: [],
    });
  });
});

describe('who declares a write buyer self-service (D-300.10 as amended by D-300.31, D-300.33)', () => {
  it('lists the account create beside the two registrations in the manifest', () => {
    expect([...(manifest.buyerSelfServiceActions ?? [])].sort()).toEqual([
      'customer_account.create',
      'customer_account.register_social',
      'customer_account.register_standalone',
    ]);
  });

  it('puts the caller’s flag on customer_account.create, and sets none without it (the invitation acceptance, T088)', async () => {
    expect((await createCommand(true)).buyerSelfService).toBe(GRANTS.grantOf('customer_account.create'));
    expect((await createCommand()).buyerSelfService).toBeUndefined();
  });

  it('refuses a buyer’s own create it holds no grant for, rather than drop the claim (189 D-296.14)', async () => {
    await expect(createCommand(true, false)).rejects.toThrow(/holds no grant/);
  });

  it('puts the caller’s flag on register_standalone, and sets none without it: a system caller is bound', () => {
    expect(standalone({ buyerSelfService: true }).buyerSelfService).toBe(GRANTS.grantOf('customer_account.register_standalone'));
    expect(standalone().buyerSelfService).toBeUndefined();
  });

  it('always declares the federated sign-in buyer self-service: only the storefront starts it', () => {
    expect(social().buyerSelfService).toBe(GRANTS.grantOf('customer_account.register_social'));
  });

  it('declares the field set in the manifest', () => {
    expect(manifest.fieldSets).toEqual([CUSTOMER_ACCOUNT_FIELD_SET]);
    expect(manifest.adminForms ?? []).toEqual([]);
  });
});

describe('ruleCheckActions (#2030 ruling on #2086, field-rules.md §2)', () => {
  it('lists exactly the rule-check-only writers this module registers', () => {
    const ruleCheckOnly = customerAccountFieldSetRegistration.writers.filter((candidate) => candidate.ruleCheckOnly === true).map((candidate) => candidate.on.action);
    expect([...(manifest.ruleCheckActions ?? [])].sort()).toEqual([...ruleCheckOnly].sort());
    expect([...(manifest.ruleCheckActions ?? [])].sort()).toEqual(['customer_account.register_social', 'customer_account.register_standalone']);
  });
});
