import { describe, expect, it } from 'vitest';
import { AdminFormDeclarationSchema, FieldSetDeclarationSchema, SERVER_ENFORCED_OVERRIDES } from './admin-forms.js';
import { CUSTOMER_ACCOUNT_FIELD_SET, CUSTOMER_ACCOUNT_FORMS } from './customer-account-form.js';
import { adminCustomerDetailSchema } from './customers.js';
import { adminPatchMemberProfileRequestSchema } from './organizations.js';

/**
 * `specs/193-admin-form-extensions/` WP-E3 (T048, T049; FR-001, FR-013,
 * FR-015, FR-080, FR-083): the customer-account field set, owned by
 * `customer_accounts`, the edit form `customers` declares over it, and the
 * additive `extensions` members of the admin reads and writes that carry its
 * slot values.
 */

const SERVER_KINDS = new Set<string>(SERVER_ENFORCED_OVERRIDES);

describe('CUSTOMER_ACCOUNT_FIELD_SET', () => {
  it('is a valid field set owned by customer_accounts', () => {
    expect(FieldSetDeclarationSchema.safeParse(CUSTOMER_ACCOUNT_FIELD_SET).success).toBe(true);
    expect(CUSTOMER_ACCOUNT_FIELD_SET.id).toBe('customer_account');
    expect(CUSTOMER_ACCOUNT_FIELD_SET.ownerModuleId).toBe('customer_accounts');
  });

  it('holds the account profile the admin create and the profile edit write, field by field', () => {
    expect(CUSTOMER_ACCOUNT_FIELD_SET.fields.map((field) => field.key)).toEqual(['email', 'firstName', 'lastName']);
  });

  it('invites validation and writePermission on every profile field, and no requiredWhen (T128, D-300.54)', () => {
    // `customer_account.anonymized`, which writes the e-mail and both names,
    // is declared an erasure by `customer_accounts` (constitution 4.7.0 XV),
    // so no narrowed rule refuses it. Every other writer of these fields
    // projects them, so they invite a rule. `requiredWhen` is not invited:
    // core already requires all three.
    for (const field of CUSTOMER_ACCOUNT_FIELD_SET.fields) {
      expect(field.accepts.filter((kind) => SERVER_KINDS.has(kind)), field.key).toEqual(['validation', 'writePermission']);
    }
  });

  it('never invites hidden on a field required on create', () => {
    for (const field of CUSTOMER_ACCOUNT_FIELD_SET.fields) {
      if (field.required) expect(field.accepts, field.key).not.toContain('hidden');
    }
  });
});

describe('CUSTOMER_ACCOUNT_FORMS', () => {
  it('declares the customer page’s edit form over the customer-account field set', () => {
    const form = CUSTOMER_ACCOUNT_FORMS.edit;
    expect(AdminFormDeclarationSchema.safeParse(form).success).toBe(true);
    expect(form).toMatchObject({ id: 'customer_account.edit', fieldSet: 'customer_account', mode: 'edit' });
  });

  it('lays out one section, which shows no core field: the page edits none of the profile', () => {
    // The customer page edits none of the profile (the organization's member
    // dialog does): the section is where a slot field lands, saved by the
    // page's one Save (FR-016), and it renders nothing on its own.
    expect(CUSTOMER_ACCOUNT_FORMS.edit.sections).toEqual([{ key: 'details', keys: [] }]);
  });
});

describe('the customer reads and writes carry extensions (FR-013, FR-015)', () => {
  const detail = {
    id: '00000000-0000-4000-8000-0000000000c1',
    email: 'buyer@example.test',
    firstName: 'Bea',
    lastName: 'Uyer',
    organizationId: null,
    organizationName: null,
    customerGroupId: null,
    customerGroupName: null,
    blocked: false,
    deleted: false,
    createdAt: '2026-11-28T00:00:00.000Z',
    lastLoginAt: null,
    block: null,
    deletion: null,
    emailVerifiedAt: null,
    twoFactorEnabled: false,
    preferredLanguage: null,
    salesChannelIds: [],
    defaults: { shippingAddressId: null, billingAddressId: null, paymentMethodId: null, deliveryMethodId: null },
    customFieldValues: {},
  };

  it('keeps a requested module’s attributes on the customer detail, and parses a detail without them as before', () => {
    const base = adminCustomerDetailSchema.safeParse(detail);
    // The fixture is the detail as it was; if the schema moved, say where.
    expect(base.success, JSON.stringify(base.error?.issues)).toBe(true);
    expect(base.data).not.toHaveProperty('extensions');
    const extensions = { acme_erp: { erpCode: 'E-1' }, acme_crm: null };
    expect(adminCustomerDetailSchema.parse({ ...detail, extensions }).extensions).toEqual(extensions);
  });

  it('keeps extensions on the member profile edit, still asking for a profile field', () => {
    const extensions = { acme_erp: { erpCode: 'E-1' } };
    expect(adminPatchMemberProfileRequestSchema.parse({ firstName: 'Ada', extensions }).extensions).toEqual(extensions);
    expect(adminPatchMemberProfileRequestSchema.parse({ firstName: 'Ada' })).not.toHaveProperty('extensions');
    expect(adminPatchMemberProfileRequestSchema.safeParse({ firstName: 'Ada', extensions: { 'Bad-Key': {} } }).success).toBe(false);
    expect(adminPatchMemberProfileRequestSchema.safeParse({ extensions }).success).toBe(false);
  });
});
