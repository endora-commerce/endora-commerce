import { describe, expect, it } from 'vitest';
import { FIELD_PATTERN_VECTORS } from '@endora-commerce/contracts/admin-forms.vectors';
import { byCodePoint, contradictionOf, mergeValidation, violationsOf } from './rules.js';

/**
 * `specs/193-admin-form-extensions/` D-300.14: every sort of the seal and the
 * effective forms is by code point, so the order does not depend on the
 * machine's locale data.
 */
describe('byCodePoint (193 D-300.14)', () => {
  it('orders by code point, where localeCompare would not', () => {
    const values = ['b', 'B', '_a', 'a', 'acme_ui', 'acmeb'];
    expect([...values].sort(byCodePoint)).toEqual(['B', '_a', 'a', 'acme_ui', 'acmeb', 'b']);
    expect([...values].sort((x, y) => x.localeCompare(y, 'en'))).not.toEqual([...values].sort(byCodePoint));
  });

  it('answers 0 for equal identifiers', () => {
    expect(byCodePoint('widget', 'widget')).toBe(0);
  });
});

/**
 * Issue #2030 (`contracts/field-rules.md` §1): several modules' patterns and
 * formats on one field hold by conjunction, each tested on its own.
 */
describe('patterns and formats by conjunction (#2030)', () => {
  it('answers each shared pattern vector, one pattern at a time', () => {
    for (const vector of FIELD_PATTERN_VECTORS) {
      const merged = mergeValidation(vector.patterns.map((pattern, index) => ({ moduleId: `m${index}`, validation: { pattern } })));
      const broken = violationsOf('string', vector.value, merged, () => true).some((violation) => violation.code === 'pattern');
      expect(broken, vector.name).toBe(!vector.expected);
    }
  });

  it('attributes a broken pattern to the module that set it', () => {
    const merged = mergeValidation([
      { moduleId: 'digits', validation: { pattern: '^(\\d)\\1$' } },
      { moduleId: 'letters', validation: { pattern: '^([a-z])\\1' } },
    ]);
    expect(violationsOf('string', '11', merged, () => true)).toEqual([expect.objectContaining({ code: 'pattern', moduleId: 'letters' })]);
  });

  it('holds two formats on one field, and is no contradiction', () => {
    const merged = mergeValidation([
      { moduleId: 'acme', validation: { format: 'email' } },
      { moduleId: 'vendor', validation: { format: 'vendor.corp_domain' } },
    ]);
    expect(contradictionOf({ key: 'email', type: 'string', required: false, accepts: ['validation'] }, merged)).toBeNull();
    const validate = (format: string, value: string) => (format === 'email' ? value.includes('@') : value.endsWith('@corp.example'));
    expect(violationsOf('string', 'anna@corp.example', merged, validate)).toEqual([]);
    expect(violationsOf('string', 'anna@else.example', merged, validate)).toEqual([
      expect.objectContaining({ code: 'format', moduleId: 'vendor', params: { format: 'vendor.corp_domain' } }),
    ]);
  });
});
