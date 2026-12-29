import { describe, expect, it } from 'vitest';
import {
  EffectiveFormsResponseSchema,
  EffectiveSlotOverrideSchema,
  FORM_LAYOUT_OVERRIDE_CODES,
  FORM_LAYOUT_TEXT_LIMITS,
  FormLayoutDetailSchema,
  FormLayoutListResponseSchema,
  FormLayoutOverrideInvalidDetailSchema,
  FormLayoutOverrideRowSchema,
  FormLayoutResetRequestSchema,
  FormLayoutSetRequestSchema,
  FormLayoutUndoResponseSchema,
  FormLayoutWriteResponseSchema,
  OPERATOR_KINDS,
  SLOT_OPERATOR_KINDS,
  formLayout,
} from './admin-forms.js';
import { ERROR_CODES } from './errors.js';

/**
 * `specs/193-admin-form-extensions/` WP-L1 (T094, D-300.17;
 * `contracts/operator-form-layout.md` §2, `field-overrides.md` §2): the
 * operator layer's wire shapes, the slot rows of the effective forms, and
 * `formLayout`'s `hidden` on a slot's wire key.
 */

const ROW = {
  id: '00000000-0000-4000-8000-000000000001',
  formId: 'organization.edit',
  fieldKey: 'name',
  labels: { en: 'Company', pl: 'Firma' },
  helps: null,
  placeholders: null,
  section: null,
  before: null,
  after: null,
  hidden: false,
  readOnly: false,
  version: 1,
  updatedAt: '2026-11-28T10:00:00.000Z',
};

describe('slot operator kinds (D-300.17)', () => {
  it('are label, help, position and hidden — a subset of the operator kinds', () => {
    expect(SLOT_OPERATOR_KINDS).toEqual(['label', 'help', 'position', 'hidden']);
    for (const kind of SLOT_OPERATOR_KINDS) expect(OPERATOR_KINDS).toContain(kind);
  });
});

describe('EffectiveSlotOverrideSchema and forms[].slots (field-overrides.md §2)', () => {
  const slot = {
    key: 'acme_erp.code',
    label: { source: 'operator', text: { en: 'ERP code', pl: 'Kod ERP' } },
    position: { after: 'name' },
    hidden: false,
    operatorKinds: ['label', 'position'],
  };

  it('accepts a slot row with operator text and a position', () => {
    expect(EffectiveSlotOverrideSchema.safeParse(slot).success).toBe(true);
    expect(EffectiveSlotOverrideSchema.safeParse({ key: 'acme_erp.code', hidden: true, operatorKinds: ['hidden'] }).success).toBe(true);
  });

  it('requires hidden and operatorKinds', () => {
    expect(EffectiveSlotOverrideSchema.safeParse({ key: 'acme_erp.code', operatorKinds: [] }).success).toBe(false);
    expect(EffectiveSlotOverrideSchema.safeParse({ key: 'acme_erp.code', hidden: false }).success).toBe(false);
  });

  it('keeps slots optional on a form: absent means none', () => {
    const form = { id: 'organization.edit', fieldSet: 'organization', fields: [] };
    expect(EffectiveFormsResponseSchema.safeParse({ forms: [form] }).success).toBe(true);
    const parsed = EffectiveFormsResponseSchema.parse({ forms: [{ ...form, slots: [slot] }] });
    expect(parsed.forms[0]!.slots).toHaveLength(1);
  });
});

describe('formLayout honours hidden on a slot wire key (D-300.17)', () => {
  it('emits nothing for the hidden slot and keeps the own-module slots anchored on it', () => {
    const layout = formLayout({
      sections: [{ key: 'identity', keys: ['name', 'taxId'] }],
      hidden: ['acme.code'],
      slots: [
        { moduleId: 'acme', key: 'code', anchor: { field: 'name', position: 'after' }, weight: 0 },
        { moduleId: 'acme', key: 'suffix', anchor: { field: 'acme.code', position: 'after' }, weight: 0 },
      ],
    });
    expect(layout.flatMap((section) => section.items.map((item) => item.key))).toEqual(['name', 'acme.suffix', 'taxId']);
  });
});

describe('FormLayoutOverrideRowSchema (operator-form-layout.md §1)', () => {
  it('accepts a stored row as served', () => {
    expect(FormLayoutOverrideRowSchema.safeParse(ROW).success).toBe(true);
  });
});

describe('FormLayoutSetRequestSchema (operator-form-layout.md §2)', () => {
  it('accepts one batch of fields with their versions', () => {
    const body = {
      fields: [
        { key: 'name', version: 0, labels: { en: 'Company', pl: 'Firma' }, position: { after: 'taxId' } },
        { key: 'acme_erp.code', version: 3, hidden: true },
      ],
    };
    expect(FormLayoutSetRequestSchema.safeParse(body).success).toBe(true);
  });

  it('refuses more than 200 fields, a key twice and before together with after', () => {
    const many = Array.from({ length: 201 }, (_, index) => ({ key: `k${String(index)}`, version: 0 }));
    expect(FormLayoutSetRequestSchema.safeParse({ fields: many }).success).toBe(false);
    expect(FormLayoutSetRequestSchema.safeParse({ fields: [{ key: 'name', version: 0 }, { key: 'name', version: 0 }] }).success).toBe(false);
    expect(FormLayoutSetRequestSchema.safeParse({ fields: [{ key: 'name', version: 0, position: { before: 'a', after: 'b' } }] }).success).toBe(false);
  });

  it('takes any translation language, refuses what is no language code, and leaves a missing one to the Command (issue #2599)', () => {
    const accepts = (labels: Record<string, string>): boolean =>
      FormLayoutSetRequestSchema.safeParse({ fields: [{ key: 'name', version: 0, labels }] }).success;
    expect(accepts({ en: 'Company', pl: 'Firma', de: 'Firma' })).toBe(true);
    expect(accepts({ en: 'Company' })).toBe(true);
    expect(accepts({ de: 'Firma' })).toBe(true);
    expect(accepts({ en: 'Company', German: 'Firma' })).toBe(false);
    expect(accepts({ en: 'Company', 'de-DE': 'Firma' })).toBe(false);
  });

  it('refuses a negative or fractional version', () => {
    expect(FormLayoutSetRequestSchema.safeParse({ fields: [{ key: 'name', version: -1 }] }).success).toBe(false);
    expect(FormLayoutSetRequestSchema.safeParse({ fields: [{ key: 'name', version: 1.5 }] }).success).toBe(false);
  });
});

describe('FormLayoutResetRequestSchema', () => {
  it('takes some keys, or none for all', () => {
    expect(FormLayoutResetRequestSchema.safeParse({}).success).toBe(true);
    expect(FormLayoutResetRequestSchema.safeParse({ keys: ['name'] }).success).toBe(true);
    expect(FormLayoutResetRequestSchema.safeParse({ keys: [] }).success).toBe(false);
  });
});

describe('the refusal codes and limits', () => {
  it('names the eight FORM_LAYOUT_OVERRIDE_INVALID codes', () => {
    expect([...FORM_LAYOUT_OVERRIDE_CODES].sort()).toEqual(
      [
        'override-not-accepted',
        'hidden-required-field',
        'required-not-fillable',
        'unknown-field',
        'unknown-section',
        'unknown-form',
        'language-missing',
        'too-long',
      ].sort(),
    );
    expect(FormLayoutOverrideInvalidDetailSchema.safeParse({ path: 'fields.0.hidden', code: 'hidden-required-field' }).success).toBe(true);
    expect(FormLayoutOverrideInvalidDetailSchema.safeParse({ path: 'fields.0.hidden', code: 'nope' }).success).toBe(false);
  });

  it('caps labels and placeholders at 200 characters and help at 280', () => {
    expect(FORM_LAYOUT_TEXT_LIMITS).toEqual({ label: 200, help: 280, placeholder: 200 });
  });

  it('declares both error codes', () => {
    expect(ERROR_CODES.FORM_LAYOUT_OVERRIDE_INVALID).toBe('FORM_LAYOUT_OVERRIDE_INVALID');
    expect(ERROR_CODES.FORM_LAYOUT_VERSION_CONFLICT).toBe('FORM_LAYOUT_VERSION_CONFLICT');
  });
});

describe('the screen responses (operator-form-layout.md §2)', () => {
  it('lists forms with presence and override counts', () => {
    expect(
      FormLayoutListResponseSchema.safeParse({ forms: [{ id: 'organization.edit', fieldSet: 'organization', ownerPresent: true, overrideCount: 2 }] })
        .success,
    ).toBe(true);
  });

  it('describes one form: per-field layers, accepts, locks and status, and the slot rows apart', () => {
    const detail = {
      id: 'organization.create',
      fieldSet: 'organization',
      mode: 'create',
      ownerPresent: true,
      sections: [{ key: 'identity', keys: ['name'] }],
      fields: [
        {
          key: 'name',
          core: { section: 'identity', required: true },
          code: [
            {
              module: 'acme',
              origin: 'deployment',
              kinds: ['label', 'validation'],
              values: { label: { source: 'code', module: 'acme', key: 'fields.name' } },
            },
          ],
          operator: ROW,
          accepts: ['label', 'hidden'],
          locks: [{ kind: 'hidden', reason: 'required' }, { kind: 'readOnly', reason: 'not-accepted' }],
          status: 'active',
          notices: [],
        },
        {
          key: 'legacyKey',
          core: null,
          code: [],
          operator: { ...ROW, fieldKey: 'legacyKey' },
          accepts: [],
          locks: [],
          status: 'orphaned',
          notices: [],
        },
      ],
      slots: [
        {
          key: 'acme_erp.code',
          operator: { ...ROW, fieldKey: 'acme_erp.code' },
          accepts: [...SLOT_OPERATOR_KINDS],
          status: 'owner-absent',
          notices: ['position-fallback'],
        },
      ],
    };
    expect(FormLayoutDetailSchema.safeParse(detail).success).toBe(true);
    // The server never answers `orphaned` for a slot row: that is the screen's.
    const orphanedSlot = { ...detail, slots: [{ ...detail.slots[0]!, status: 'orphaned' }] };
    expect(FormLayoutDetailSchema.safeParse(orphanedSlot).success).toBe(false);
  });
});

describe('operations and undo (D-300.43)', () => {
  it('answers a write with its operationId, or null when it changed nothing — never revert records', () => {
    expect(FormLayoutWriteResponseSchema.safeParse({ formId: 'organization.edit', operationId: '00000000-0000-4000-8000-000000000009', rows: [ROW] }).success).toBe(true);
    expect(FormLayoutWriteResponseSchema.safeParse({ formId: 'organization.edit', operationId: null, rows: [] }).success).toBe(true);
    expect(FormLayoutWriteResponseSchema.safeParse({ formId: 'organization.edit', rows: [] }).success).toBe(false);
    expect(Object.keys(FormLayoutWriteResponseSchema.shape)).not.toContain('revert');
  });

  it('answers an undo with its undoStatus, the rows reverted and the conflicts by row and key', () => {
    const undo = {
      operationId: 'op-1',
      undoStatus: 'partially_reverted',
      reverted: ['row-1'],
      conflicts: [{ recordId: 'row-2', fieldKey: 'kind', reason: 'changed_since_operation' }],
    };
    expect(FormLayoutUndoResponseSchema.safeParse(undo).success).toBe(true);
    for (const reason of ['missing', 'no-longer-valid']) {
      expect(FormLayoutUndoResponseSchema.safeParse({ ...undo, conflicts: [{ recordId: 'row-2', fieldKey: 'kind', reason }] }).success).toBe(true);
    }
    expect(FormLayoutUndoResponseSchema.safeParse({ ...undo, conflicts: [{ recordId: 'row-2', reason: 'missing' }] }).success).toBe(false);
    expect(FormLayoutUndoResponseSchema.safeParse({ ...undo, undoStatus: 'done' }).success).toBe(false);
  });

  it('declares the already-reverted code', () => {
    expect(ERROR_CODES.FORM_LAYOUT_OPERATION_ALREADY_REVERTED).toBe('FORM_LAYOUT_OPERATION_ALREADY_REVERTED');
  });
});
