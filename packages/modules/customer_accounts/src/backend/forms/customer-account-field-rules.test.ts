/**
 * Issue #2115, D-300.90 (`specs/193-admin-form-extensions/` `contracts/field-rules.md`
 * §5 step 5, `field-overrides.md` §2).
 *
 * The organization member dialog's add way creates an account through
 * `customer_account.create`, whose writer names no `changed`: the check
 * then counts every key the create writes with a value as changed, so a
 * `writePermission` on any profile key refuses a create by an operator
 * without it. That is why the dialog blocks a create whose required field it
 * shows read-only, rather than sending a write the server must refuse.
 *
 * And the set's rules are served to that dialog as `fieldSets`, although the
 * only form over the set (`customer_account.edit`) shows no core key: the
 * entry needs its owner only.
 */
import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_ACCOUNT_FIELD_SET,
  CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS,
  type CustomerAccountCreateHookData,
  type FieldOverride,
} from '@endora-commerce/contracts';
import type { CommandActor } from '@endora-commerce/platform/commands';
import { sealedFormRegistry } from '@endora-commerce/test-kit/forms';
import { manifest } from '../../manifest.js';
import { customerAccountFieldSetRegistration } from './customer-account-field-set.js';

const ADMIN = { actorAdminUserId: '00000000-0000-4000-8000-000000211501', impersonatedCustomerAccountId: null, kind: 'admin' } as CommandActor;
const GUARD = 'acme:member_names';

const NAMES_GUARDED: readonly FieldOverride[] = [
  { target: 'customer_account.lastName', writePermission: GUARD, reason: 'Names come from the HR feed.' },
  { target: 'customer_account.email', validation: { maxLength: 60 }, reason: 'The mail relay holds 60 characters.' },
];

function registry(granted: readonly string[], isPresent: (moduleId: string) => boolean = () => true) {
  return sealedFormRegistry({
    permissionChecker: () => ({ hasPermission: async (_admin: string, code: string) => granted.includes(code) }) as never,
    writers: [{ moduleId: 'customer_accounts', registration: customerAccountFieldSetRegistration }],
    fieldSets: [{ moduleId: 'customer_accounts', set: CUSTOMER_ACCOUNT_FIELD_SET }],
    adminForms: (manifest.adminForms ?? []).map((form) => ({ moduleId: 'customer_accounts', form })),
    formOverrides: NAMES_GUARDED.map((override) => ({ moduleId: 'acme', override })),
    hookableActions: (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'customer_accounts', ...declaration })),
    moduleDependencies: { customer_accounts: [], acme: ['customer_accounts'] },
    permissionCodes: [...(manifest.permissions ?? []).map((permission) => permission.code), GUARD],
    origins: { customer_accounts: 'core', acme: 'deployment' },
    isPresent,
  });
}

const created = (profile: { email: string; firstName: string; lastName: string }): CustomerAccountCreateHookData =>
  ({ customerAccount: { id: '00000000-0000-4000-8000-000000211502', ...profile } }) as unknown as CustomerAccountCreateHookData;

async function create(granted: readonly string[], profile: { email: string; firstName: string; lastName: string }) {
  const action = CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS.create.action;
  const check = registry(granted).fieldRuleCheck(action);
  expect(check, `'${action}' has a field-rule check`).toBeDefined();
  try {
    await check!({ action, objectType: 'customer_account', objectId: '00000000-0000-4000-8000-000000211502', data: created(profile), actor: ADMIN, buyerSelfService: false });
    return null;
  } catch (error) {
    return error as { statusCode?: number; code?: string; details?: readonly { path: string }[] };
  }
}

describe('the member create counts every written field as changed (field-rules.md §5 step 5, #2115)', () => {
  it('names no changed, so its projection leaves the check to count the written values', () => {
    const writer = customerAccountFieldSetRegistration.writers.find((candidate) => candidate.on === CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS.create)!;
    const projection = writer.project(created({ email: 'a@example.com', firstName: 'Ada', lastName: 'Lovelace' }));
    expect(projection).not.toHaveProperty('changed');
    expect(projection).toMatchObject({ before: null });
  });

  it('refuses a create by an operator without a guarded key’s permission, naming that key', async () => {
    const refusal = await create([], { email: 'ada@example.com', firstName: 'Ada', lastName: 'Lovelace' });
    expect(refusal).toMatchObject({ statusCode: 403, code: 'FIELD_WRITE_FORBIDDEN' });
    expect(refusal!.details!.map((detail) => detail.path)).toEqual(['lastName']);
  });

  it('lets the same create through with the permission', async () => {
    expect(await create([GUARD], { email: 'ada@example.com', firstName: 'Ada', lastName: 'Lovelace' })).toBeNull();
  });
});

describe('the set’s rules are served as fieldSets though no form shows a core key (#2115, D-300.90)', () => {
  it('serves the guarded and narrowed keys with the owner present', async () => {
    const { response } = await registry([]).effectiveForms();
    // `customer_account.edit` is `customers`' form, slot-only: no served form shows a profile key.
    expect(response.forms.flatMap((form) => form.fields)).toEqual([]);
    expect(response.fieldSets).toEqual([
      {
        id: 'customer_account',
        fields: [
          { key: 'email', validation: { maxLength: 60 }, overriddenBy: [{ module: 'acme', origin: 'deployment', kinds: ['validation'] }] },
          { key: 'lastName', writePermission: GUARD, overriddenBy: [{ module: 'acme', origin: 'deployment', kinds: ['writePermission'] }] },
        ],
      },
    ]);
  });

  it('serves nothing with the owner off', async () => {
    const { response } = await registry([], (moduleId) => moduleId !== 'customer_accounts').effectiveForms();
    expect(response).not.toHaveProperty('fieldSets');
  });
});
