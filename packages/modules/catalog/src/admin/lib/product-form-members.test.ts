import { describe, expect, it } from 'vitest';
import type { EffectiveMember } from '@endora-commerce/contracts';
import { ATTRIBUTE_FAMILY, attributeCodeOf, attributeMemberNotice, type AttributeLookup } from './product-form-members.js';

/**
 * `specs/193-admin-form-extensions/` T065e (WP-P7a; D-300.86, D-300.87) — the Attributes tab's
 * member lines, as a pure model. A member is live on the product when its key is in the
 * product's attributes. A served member that is not live, or a live member's anchor that is not
 * live, is asked about once (`GET …/attributes/:code`). Only an answered `404` makes a line: an
 * attribute that exists elsewhere is dormant here, and a failed or pending answer says nothing,
 * because a line that claims an attribute is gone has to be true.
 */

const member = (key: string, extra: Partial<EffectiveMember> = {}): EffectiveMember => ({
  key,
  family: ATTRIBUTE_FAMILY,
  overriddenBy: [],
  operatorKinds: [],
  ...extra,
});

const LIVE = ['attributeValues.color', 'attributeValues.size'];
const lookups = (entries: Record<string, AttributeLookup>) => new Map(Object.entries(entries));

describe('attributeMemberNotice (T065e, D-300.87)', () => {
  it('a member override whose attribute is unresolved and answered 404 is missing', () => {
    const members = [member('attributeValues.gone', { label: { source: 'operator', text: { en: 'Gone' } } })];
    expect(attributeMemberNotice({ members, live: LIVE, lookups: lookups({ 'attributeValues.gone': 'missing' }) })).toEqual({
      missing: ['attributeValues.gone'],
      anchorsMissing: [],
    });
  });

  it('one answered otherwise, or not asked, is not: dormant, failed and pending say nothing', () => {
    const members = [member('attributeValues.gone', { label: { source: 'operator', text: { en: 'Gone' } } })];
    for (const answer of [lookups({ 'attributeValues.gone': 'present' }), lookups({ 'attributeValues.gone': 'unknown' }), lookups({})]) {
      expect(attributeMemberNotice({ members, live: LIVE, lookups: answer })).toEqual({ missing: [], anchorsMissing: [] });
    }
  });

  it('a live member whose anchor is unresolved and answered 404 has an anchor line; otherwise none', () => {
    const members = [member('attributeValues.color', { position: { module: 'custom_fields', after: 'attributeValues.gone' } })];
    expect(attributeMemberNotice({ members, live: LIVE, lookups: lookups({ 'attributeValues.gone': 'missing' }) })).toEqual({
      missing: [],
      anchorsMissing: [{ member: 'attributeValues.color', anchor: 'attributeValues.gone' }],
    });
    for (const answer of [lookups({ 'attributeValues.gone': 'present' }), lookups({ 'attributeValues.gone': 'unknown' }), lookups({})]) {
      expect(attributeMemberNotice({ members, live: LIVE, lookups: answer }).anchorsMissing).toEqual([]);
    }
  });

  it('a live anchor is never a line, and a dormant member’s missing anchor is not either: it is not rendered', () => {
    const members = [
      member('attributeValues.size', { position: { module: 'acme', before: 'attributeValues.color' } }),
      member('attributeValues.dormant', { position: { module: 'acme', after: 'attributeValues.gone' } }),
    ];
    expect(
      attributeMemberNotice({ members, live: LIVE, lookups: lookups({ 'attributeValues.dormant': 'present', 'attributeValues.gone': 'missing' }) }),
    ).toEqual({ missing: [], anchorsMissing: [] });
  });

  it('reads only the attribute family’s members, and nothing without an effective form', () => {
    const other = [member('optionValues.gone', { family: 'optionValues.*', label: { source: 'operator', text: { en: 'Gone' } } })];
    expect(attributeMemberNotice({ members: other, live: LIVE, lookups: lookups({ 'optionValues.gone': 'missing' }) })).toEqual({ missing: [], anchorsMissing: [] });
    expect(attributeMemberNotice({ members: undefined, live: LIVE, lookups: lookups({}) })).toEqual({ missing: [], anchorsMissing: [] });
  });

  it('names a member by its attribute code', () => {
    expect(attributeCodeOf('attributeValues.color')).toBe('color');
  });
});
