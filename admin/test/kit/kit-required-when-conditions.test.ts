import { describe, expect, it } from 'vitest';
import type { EffectiveFieldRule, FieldCondition } from '@endora-commerce/contracts';
import { REQUIRED_WHEN_CONTRIBUTION_VECTORS } from '@endora-commerce/contracts/admin-forms.vectors';
import { clientFieldViolations, isEffectivelyRequired, requiredWhenConditionsOf } from '@endora-commerce/admin-kit/lib';

/**
 * Issue #2129, D-300.94 (`contracts/field-rules.md` §5 – §6): the client holds
 * each served `requiredWhen` contribution on its own changed fields, as the
 * server's check does, and requires the field when any held one is true. A
 * server that serves no list still serves the deprecated combined key, which
 * is then read as one condition.
 */

const rule = (values: Partial<EffectiveFieldRule> & { key: string }): EffectiveFieldRule => ({ overriddenBy: [], ...values });

function violationsFor(vector: (typeof REQUIRED_WHEN_CONTRIBUTION_VECTORS)[number], field: EffectiveFieldRule) {
  return clientFieldViolations({
    mode: 'edit',
    fieldSet: { fields: [] },
    fields: [field],
    keys: Object.keys(vector.after),
    values: vector.after,
    initialValues: vector.before,
  });
}

describe('requiredWhenConditions in the admin kit (#2129, D-300.94)', () => {
  it('holds each served contribution on its own changed fields, over the shared vectors', () => {
    for (const vector of REQUIRED_WHEN_CONTRIBUTION_VECTORS) {
      const field = rule({ key: vector.target, requiredWhenConditions: vector.contributions.map((contribution) => contribution.requiredWhen) });
      const required = violationsFor(vector, field).some((violation) => violation.path === vector.target && violation.code === 'required');
      expect(required, vector.name).toBe(vector.required);
    }
  });

  it('prefers the list over the deprecated combined key', () => {
    const vector = REQUIRED_WHEN_CONTRIBUTION_VECTORS[0]!;
    const conditions = vector.contributions.map((contribution) => contribution.requiredWhen);
    const field = rule({ key: vector.target, requiredWhenConditions: conditions, requiredWhen: { any: conditions } });
    expect(violationsFor(vector, field)).toEqual([]);
  });

  it('reads the deprecated combined key as one condition when no list is served', () => {
    const vector = REQUIRED_WHEN_CONTRIBUTION_VECTORS[0]!;
    const combined: FieldCondition = { any: vector.contributions.map((contribution) => contribution.requiredWhen) };
    expect(requiredWhenConditionsOf(rule({ key: vector.target, requiredWhen: combined }))).toEqual([combined]);
    expect(violationsFor(vector, rule({ key: vector.target, requiredWhen: combined }))).toEqual([{ path: vector.target, code: 'required' }]);
    expect(requiredWhenConditionsOf(rule({ key: vector.target }))).toEqual([]);
  });

  it('requires a touched field when any contribution is true', () => {
    const vector = REQUIRED_WHEN_CONTRIBUTION_VECTORS[0]!;
    const field = rule({ key: vector.target, requiredWhenConditions: vector.contributions.map((contribution) => contribution.requiredWhen) });
    const violations = clientFieldViolations({
      mode: 'edit',
      fieldSet: { fields: [] },
      fields: [field],
      keys: Object.keys(vector.after),
      values: { ...vector.before, lastName: ' ' },
      initialValues: vector.before,
    });
    expect(violations).toEqual([{ path: vector.target, code: 'required' }]);
  });

  it('isEffectivelyRequired: true when any served contribution is true', () => {
    const vector = REQUIRED_WHEN_CONTRIBUTION_VECTORS[0]!;
    const conditions = vector.contributions.map((contribution) => contribution.requiredWhen);
    expect(isEffectivelyRequired(rule({ key: vector.target, requiredWhenConditions: conditions }), vector.after)).toBe(true);
    expect(isEffectivelyRequired(rule({ key: vector.target, requiredWhenConditions: [conditions[0]!] }), vector.after)).toBe(false);
    expect(isEffectivelyRequired(rule({ key: vector.target }), vector.after)).toBe(false);
  });
});
