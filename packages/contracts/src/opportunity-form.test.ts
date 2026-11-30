import { describe, expect, it } from 'vitest';
import {
  AdminFormDeclarationSchema,
  FieldSetDeclarationSchema,
  SERVER_ENFORCED_OVERRIDES,
} from './admin-forms.js';
import {
  AdminCreateOpportunityBodySchema,
  AdminUpdateOpportunityBodySchema,
  CreateOpportunityRequestSchema,
  OpportunityDetailSchema,
  UpdateOpportunityRequestSchema,
} from './crm.js';
import { OPPORTUNITY_FIELD_SET, OPPORTUNITY_FORMS } from './opportunity-form.js';

/**
 * `specs/193-admin-form-extensions/` WP-E4 (T050, T051; FR-001, FR-013,
 * FR-080): the opportunity field set and its two admin forms, the `extensions`
 * member the admin create and update bodies gain, and the read wire's
 * `extensions` on the detail.
 */

const SERVER_KINDS = new Set<string>(SERVER_ENFORCED_OVERRIDES);

describe('OPPORTUNITY_FIELD_SET', () => {
  it('is a valid field set owned by crm', () => {
    expect(FieldSetDeclarationSchema.safeParse(OPPORTUNITY_FIELD_SET).success).toBe(true);
    expect(OPPORTUNITY_FIELD_SET.id).toBe('opportunity');
    expect(OPPORTUNITY_FIELD_SET.ownerModuleId).toBe('crm');
  });

  it('accepts a server-enforced kind only on the fields every bus writer projects (I-5)', () => {
    // `organizationId` is also written by the organization merge
    // (`crm.opportunity.merge_reassign`), `assignedAdminUserId` by
    // `crm.opportunity.assign` and `tagIds` by `crm.opportunity.tag_set`, none
    // of which is a registered writer; `currency` is fixed on create.
    const enforced = OPPORTUNITY_FIELD_SET.fields
      .filter((field) => field.accepts.some((kind) => SERVER_KINDS.has(kind)))
      .map((field) => field.key)
      .sort();
    expect(enforced).toEqual([
      'customerAccountId',
      'description',
      'expectedCloseDate',
      'manualValue',
      'salesChannelId',
      'title',
      'valueMode',
    ]);
  });

  it('invites no rule a document placement could break on the fields its automatic creation leaves empty', () => {
    // An Opportunity created for a placed Order or Quote Request may leave
    // every one of these empty (a Quote Request has no Sales Channel), under a
    // system actor. `writePermission` is never asked of a system
    // actor, and `validation` / `requiredWhen` would refuse that creation.
    for (const key of ['customerAccountId', 'description', 'expectedCloseDate', 'manualValue', 'salesChannelId']) {
      const field = OPPORTUNITY_FIELD_SET.fields.find((candidate) => candidate.key === key);
      expect(field?.accepts, key).toContain('writePermission');
      expect(field?.accepts, key).not.toContain('validation');
      expect(field?.accepts, key).not.toContain('requiredWhen');
    }
  });

  it('declares the value mode the automatic creation writes as a system value', () => {
    const mode = OPPORTUNITY_FIELD_SET.fields.find((field) => field.key === 'valueMode');
    expect(mode?.systemValues).toEqual(['computed']);
  });

  it('never invites hidden on a field required on create', () => {
    for (const field of OPPORTUNITY_FIELD_SET.fields) {
      if (field.required) expect(field.accepts, field.key).not.toContain('hidden');
    }
  });
});

describe('OPPORTUNITY_FORMS', () => {
  const keys = new Set<string>(OPPORTUNITY_FIELD_SET.fields.map((field) => field.key));

  it.each([
    ['create', 'opportunity.create', 'create'],
    ['edit', 'opportunity.edit', 'edit'],
  ] as const)('declares %s as %s over the opportunity field set', (member, id, mode) => {
    const form = OPPORTUNITY_FORMS[member];
    expect(AdminFormDeclarationSchema.safeParse(form).success).toBe(true);
    expect(form).toMatchObject({ id, fieldSet: 'opportunity', mode });
    for (const section of form.sections) for (const key of section.keys) expect(keys.has(key), key).toBe(true);
  });

  it('shows every field required on create on the create form', () => {
    const shown = new Set<string>(OPPORTUNITY_FORMS.create.sections.flatMap((section) => [...section.keys]));
    for (const field of OPPORTUNITY_FIELD_SET.fields) {
      if (field.required) expect(shown.has(field.key), field.key).toBe(true);
    }
  });

  it('shows on the edit form no field an edit cannot change', () => {
    const shown = OPPORTUNITY_FORMS.edit.sections.flatMap((section) => [...section.keys]);
    expect(shown).not.toContain('organizationId');
    expect(shown).not.toContain('currency');
  });
});

describe('the admin opportunity bodies carry extensions (FR-013)', () => {
  const create = { title: 'Fleet renewal', organizationId: '00000000-0000-4000-8000-00000000c001', currency: 'PLN' };
  const extensions = { acme_erp: { erpCode: 'E-1' } };

  it('keeps extensions on the admin create and update body', () => {
    expect(AdminCreateOpportunityBodySchema.parse({ ...create, extensions }).extensions).toEqual(extensions);
    expect(AdminUpdateOpportunityBodySchema.parse({ extensions }).extensions).toEqual(extensions);
  });

  it('is optional, so a body without it parses as before', () => {
    expect(AdminCreateOpportunityBodySchema.parse(create)).not.toHaveProperty('extensions');
    expect(AdminUpdateOpportunityBodySchema.parse({ title: 'Renamed' })).not.toHaveProperty('extensions');
  });

  it('refuses an invalid extensions object, and keeps the update strict', () => {
    expect(AdminCreateOpportunityBodySchema.safeParse({ ...create, extensions: { 'Bad-Key': {} } }).success).toBe(false);
    expect(AdminUpdateOpportunityBodySchema.safeParse({ extensions: [] }).success).toBe(false);
    expect(AdminUpdateOpportunityBodySchema.safeParse({ currency: 'EUR' }).success).toBe(false);
  });

  it('leaves the port bodies without it', () => {
    expect(CreateOpportunityRequestSchema.parse({ ...create, extensions })).not.toHaveProperty('extensions');
    expect(UpdateOpportunityRequestSchema.safeParse({ extensions }).success).toBe(false);
  });
});

describe('the opportunity detail carries the requested extensions (D-300.1)', () => {
  it('accepts extensions per module, a module with no value as null', () => {
    const shape = OpportunityDetailSchema.shape.extensions;
    expect(shape.safeParse(undefined).success).toBe(true);
    expect(shape.safeParse({ acme_erp: { erpCode: 'E-1' }, acme_crm: null }).success).toBe(true);
    expect(shape.safeParse({ 'Not-A-Module': {} }).success).toBe(false);
  });
});
