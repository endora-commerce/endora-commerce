import { describe, expect, it } from 'vitest';
import type { EffectiveFieldRule } from '@endora-commerce/contracts';
import { FIELD_CONDITION_VECTORS } from '@endora-commerce/contracts/admin-forms.vectors';
import { clientFieldViolations, isEffectivelyRequired } from '@endora-commerce/admin-kit/lib';

/**
 * Issue #2115, D-300.90 (`contracts/field-rules.md` §6): a surface that edits a
 * field set's core keys without being a declared form checks the client rules
 * with `clientFieldViolations` over the served `fieldSets` entries — an
 * `EffectiveFieldRule`, which carries no `control`. A missing control means no
 * integer check; everything else is the declared form's check unchanged.
 */

const rule = (values: Partial<EffectiveFieldRule> & { key: string }): EffectiveFieldRule => ({ overriddenBy: [], ...values });

describe('clientFieldViolations over field-set rules (#2115)', () => {
  it('accepts EffectiveFieldRule entries, with no fieldSet declaration (every type read as string)', () => {
    const violations = clientFieldViolations({
      mode: 'create',
      fieldSet: { fields: [] },
      fields: [rule({ key: 'email', validation: { formats: ['email'], maxLength: 10 } }), rule({ key: 'firstName', validation: { required: true } })],
      keys: ['email', 'firstName', 'lastName'],
      values: { email: 'not-an-email-at-all', firstName: '' },
    });
    expect(violations.map((violation) => `${violation.path}:${violation.code}`)).toEqual(['email:too_long', 'email:format', 'firstName:required']);
  });

  it('holds only changed keys on an edit, measured against the initial values', () => {
    const fields = [rule({ key: 'email', validation: { maxLength: 5 } }), rule({ key: 'lastName', validation: { minLength: 3 } })];
    const violations = clientFieldViolations({
      mode: 'edit',
      fieldSet: { fields: [] },
      fields,
      keys: ['email', 'lastName'],
      values: { email: 'stored-long@example.com', lastName: 'Al' },
      initialValues: { email: 'stored-long@example.com', lastName: 'Alexander' },
    });
    expect(violations).toEqual([{ path: 'lastName', code: 'too_short', params: { limit: 3 } }]);
  });

  it('runs no integer check without a control', () => {
    const violations = clientFieldViolations({
      mode: 'create',
      fieldSet: { fields: [{ key: 'qty', type: 'decimal', required: false, accepts: ['validation'] }] },
      fields: [rule({ key: 'qty', validation: { min: 1 } })],
      keys: ['qty'],
      values: { qty: 1.5 },
    });
    expect(violations).toEqual([]);
  });

  it('evaluates requiredWhen as the declared form does, over the shared vectors', () => {
    for (const vector of FIELD_CONDITION_VECTORS) {
      const violations = clientFieldViolations({ mode: 'create', fieldSet: { fields: [] }, fields: [rule({ key: 'target', requiredWhen: vector.condition })], keys: ['target'], values: vector.values });
      expect(violations.some((violation) => violation.code === 'required'), vector.name).toBe(vector.expected);
      expect(isEffectivelyRequired(rule({ key: 'target', requiredWhen: vector.condition }), vector.values), vector.name).toBe(vector.expected);
    }
  });
});
