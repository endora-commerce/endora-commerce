import { describe, expect, it } from 'vitest';
import { organizationMergePreviewResponseSchema, type OrganizationMergePreview } from './organizations.merge.js';
import type { RecordMergePreview } from './record-merge.js';

/**
 * `specs/193-admin-form-extensions/` T107 (issue #2094): the Organization
 * merge preview says, per offered field, whether the requesting administrator
 * may change it. Additive: a preview without it still parses, and a record-merge
 * preview is still an Organization one.
 */
const base = {
  refusals: [],
  customFields: [],
  participants: [],
  incomplete: [],
};

describe('organizationMergePreviewResponseSchema — writable (193 T107)', () => {
  it('carries writable on an offered field', () => {
    const parsed = organizationMergePreviewResponseSchema.parse({
      data: {
        ...base,
        fields: [
          { code: 'vatStatus', survivor: 'vat_payer', loser: 'vat_exempt', default: 'survivor', writable: false },
          { code: 'name', survivor: 'Acme', loser: 'ACME', default: 'survivor', writable: true },
        ],
      },
    });
    expect(parsed.data.fields.map((field) => field.writable)).toEqual([false, true]);
  });

  it('parses a field without it: not judged', () => {
    const parsed = organizationMergePreviewResponseSchema.parse({
      data: { ...base, fields: [{ code: 'name', survivor: 'Acme', loser: 'ACME', default: 'survivor' }] },
    });
    expect(parsed.data.fields[0]!.writable).toBeUndefined();
  });

  it('refuses a writable that is not a boolean', () => {
    expect(() =>
      organizationMergePreviewResponseSchema.parse({
        data: { ...base, fields: [{ code: 'name', survivor: 'a', loser: 'b', default: 'survivor', writable: 'no' }] },
      }),
    ).toThrow();
  });

  it('keeps a record-merge preview assignable to an Organization one', () => {
    const generic: RecordMergePreview = { ...base, fields: [] };
    const organization: OrganizationMergePreview = generic;
    expect(organization.fields).toEqual([]);
  });
});

describe('organizationMergePreviewResponseSchema — orderConfirmationEmails (#2169)', () => {
  it('carries whether the admin may change the combined e-mails, with the permission when not', () => {
    const parsed = organizationMergePreviewResponseSchema.parse({
      data: { ...base, fields: [], orderConfirmationEmails: { writable: false, permission: 'acme:recipients' } },
    });
    expect(parsed.data.orderConfirmationEmails).toEqual({ writable: false, permission: 'acme:recipients' });
    expect(organizationMergePreviewResponseSchema.parse({ data: { ...base, fields: [], orderConfirmationEmails: { writable: true } } }).data.orderConfirmationEmails).toEqual({
      writable: true,
    });
  });

  it('parses a preview without it: not judged', () => {
    expect(organizationMergePreviewResponseSchema.parse({ data: { ...base, fields: [] } }).data.orderConfirmationEmails).toBeUndefined();
  });

  it('refuses a writable that is not a boolean', () => {
    expect(() => organizationMergePreviewResponseSchema.parse({ data: { ...base, fields: [], orderConfirmationEmails: { writable: 'no' } } })).toThrow();
  });
});
