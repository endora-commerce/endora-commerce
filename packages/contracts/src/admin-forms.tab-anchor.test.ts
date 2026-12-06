/**
 * `specs/197-universal-record-tabs/` WP-14 (FR-050, FR-051; data-model §4,
 * `contracts/record-tab-participation.md` P4) — a slot field anchored to a
 * contributed record tab.
 *
 * The anchor is a third variant beside `{ field }` and `{ section }`. A slot on
 * a tab sits in no section of the form, so `formLayout` never places it; the
 * tab's own order is `formTabLayout`'s, which is §5's order on one anchor —
 * `start` before `end`, then `(weight, moduleId, localKey)`, each slot followed
 * by the slots of its own module anchored on it — so the kit, the CLI check and
 * the operator screen read one answer.
 */
import { describe, expect, it } from 'vitest';

import { AdminFieldContributionSchema, formLayout, formLayoutSlotTab, formTabLayout, type FormLayoutSlot } from './admin-forms.js';

const contribution = (anchor: unknown): unknown => ({
  fieldSet: 'organization',
  forms: ['organization.edit'],
  key: 'creditNumber',
  type: 'string',
  anchor,
  weight: 0,
  labelKey: 'fields.creditNumber',
});

describe('AdminFieldContributionSchema — the tab anchor (FR-050)', () => {
  it('accepts { tab, position: start | end } with a namespaced or a plain tab id', () => {
    for (const position of ['start', 'end']) {
      expect(AdminFieldContributionSchema.safeParse(contribution({ tab: 'acme_credit.insurance', position })).success).toBe(true);
      expect(AdminFieldContributionSchema.safeParse(contribution({ tab: 'insurance', position })).success).toBe(true);
    }
  });

  it('refuses a field position on a tab, a tab id outside the record-tab id pattern, and a tab beside a section', () => {
    expect(AdminFieldContributionSchema.safeParse(contribution({ tab: 'acme_credit.insurance', position: 'after' })).success).toBe(false);
    expect(AdminFieldContributionSchema.safeParse(contribution({ tab: 'Acme.Insurance', position: 'start' })).success).toBe(false);
    expect(AdminFieldContributionSchema.safeParse(contribution({ tab: 'acme:insurance', position: 'start' })).success).toBe(false);
    expect(AdminFieldContributionSchema.safeParse(contribution({ tab: 'acme.insurance', section: 'identity', position: 'start' })).success).toBe(false);
  });
});

const tabSlot = (moduleId: string, key: string, position: 'start' | 'end', weight = 0, tab = 'acme.credit'): FormLayoutSlot => ({
  moduleId,
  key,
  anchor: { tab, position },
  weight,
});

describe('formTabLayout — the order inside one tab (data-model §4)', () => {
  const slots: FormLayoutSlot[] = [
    tabSlot('acme', 'limit', 'end', 0),
    tabSlot('acme', 'insurer', 'start', 10),
    tabSlot('acme', 'policy', 'start', 0),
    // An own-module slot anchored on a tab slot follows it, wherever its parent is laid out.
    { moduleId: 'acme', key: 'policyNote', anchor: { field: 'acme.policy', position: 'after' }, weight: 0 },
    // Another tab, and a slot in a section: neither is this tab's.
    tabSlot('acme', 'elsewhere', 'start', 0, 'acme.other'),
    { moduleId: 'acme', key: 'inSection', anchor: { section: 'identity', position: 'end' }, weight: 0 },
  ];

  it('lays the tab out start before end, by weight, with own children after their parent', () => {
    expect(formTabLayout({ tab: 'acme.credit', slots }).map((item) => item.key)).toEqual([
      'acme.policy',
      'acme.policyNote',
      'acme.insurer',
      'acme.limit',
    ]);
  });

  it('is the same answer whatever order the slots arrive in (SC-005)', () => {
    expect(formTabLayout({ tab: 'acme.credit', slots: [...slots].reverse() })).toEqual(formTabLayout({ tab: 'acme.credit', slots }));
  });

  it('drops a hidden slot, keeping its children, and a slot whose visibleWhen is false', () => {
    const conditioned: FormLayoutSlot[] = [
      ...slots,
      { ...tabSlot('acme', 'broker', 'end', 5), visibleWhen: { field: 'acme.insurer', op: 'isNotEmpty' } },
    ];
    expect(formTabLayout({ tab: 'acme.credit', slots: conditioned, hidden: ['acme.policy'], values: {} }).map((item) => item.key)).toEqual([
      'acme.policyNote',
      'acme.insurer',
      'acme.limit',
    ]);
    expect(
      formTabLayout({ tab: 'acme.credit', slots: conditioned, values: { 'acme.insurer': 'KUKE' } }).map((item) => item.key),
    ).toContain('acme.broker');
  });

  it('is empty for a tab no slot is anchored to', () => {
    expect(formTabLayout({ tab: 'acme.none', slots })).toEqual([]);
  });

  it('leaves every tab-anchored slot, and its children, out of the form’s sections', () => {
    const sections = formLayout({ sections: [{ key: 'identity', keys: ['name'] }], slots });
    expect(sections).toEqual([{ key: 'identity', items: [{ kind: 'field', key: 'name' }, { kind: 'slot', key: 'acme.inSection' }] }]);
  });
});

describe('formLayoutSlotTab — the tab a slot is laid out on', () => {
  const slots: FormLayoutSlot[] = [
    tabSlot('acme', 'policy', 'start'),
    { moduleId: 'acme', key: 'policyNote', anchor: { field: 'acme.policy', position: 'after' }, weight: 0 },
    { moduleId: 'acme', key: 'deep', anchor: { field: 'acme.policyNote', position: 'before' }, weight: 0 },
    { moduleId: 'acme', key: 'inSection', anchor: { section: 'identity', position: 'end' }, weight: 0 },
    { moduleId: 'acme', key: 'onCore', anchor: { field: 'name', position: 'after' }, weight: 0 },
    // Another module's slot named as an anchor is no chain (`foreign-slot-anchor`).
    { moduleId: 'other', key: 'foreign', anchor: { field: 'acme.policy', position: 'after' }, weight: 0 },
    // A cycle reaches no tab.
    { moduleId: 'acme', key: 'loopA', anchor: { field: 'acme.loopB', position: 'after' }, weight: 0 },
    { moduleId: 'acme', key: 'loopB', anchor: { field: 'acme.loopA', position: 'after' }, weight: 0 },
  ];
  const tabOf = (wire: string): string | null => formLayoutSlotTab(wire, slots);

  it('is the anchor’s tab, followed through the slot’s own-module chain', () => {
    expect(tabOf('acme.policy')).toBe('acme.credit');
    expect(tabOf('acme.policyNote')).toBe('acme.credit');
    expect(tabOf('acme.deep')).toBe('acme.credit');
  });

  it('is null for a slot in a section, on a core key, behind another module’s slot, in a cycle, or unknown', () => {
    expect(tabOf('acme.inSection')).toBeNull();
    expect(tabOf('acme.onCore')).toBeNull();
    expect(tabOf('other.foreign')).toBeNull();
    expect(tabOf('acme.loopA')).toBeNull();
    expect(tabOf('acme.unknown')).toBeNull();
  });
});
