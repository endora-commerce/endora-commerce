import { describe, expect, it } from 'vitest';
import { defineAdminForm, defineFieldSet, type FormLayoutOverrideRow } from '@endora-commerce/contracts';
import { sealedFormRegistry } from './index.js';

/**
 * `specs/193-admin-form-extensions/` WP-L1 — a module's own tests judge the
 * operator layer against a real sealed form registry, without naming the
 * host's `./composition` (`check:platform-surface`, host-package.md §2.7).
 */

const SET = defineFieldSet({
  id: 'widget',
  ownerModuleId: 'widgets',
  fields: [
    { key: 'name', type: 'string', required: true, accepts: ['label'] },
    { key: 'note', type: 'string', required: false, accepts: ['label', 'hidden'] },
  ],
});
const EDIT = defineAdminForm({ id: 'widget.edit', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['name', 'note'] }] });

const row: FormLayoutOverrideRow = {
  id: 'row-1',
  formId: 'widget.edit',
  fieldKey: 'note',
  labels: { en: 'Note', pl: 'Notatka' },
  helps: null,
  placeholders: null,
  section: null,
  before: null,
  after: null,
  hidden: false,
  readOnly: false,
  version: 1,
  updatedAt: new Date('2026-11-28T00:00:00Z'),
};

describe('sealedFormRegistry (193 WP-L1)', () => {
  it('seals the declarations and answers the operator layer and the effective forms', async () => {
    const present = new Set(['widgets']);
    let rows: FormLayoutOverrideRow[] = [];
    const registry = sealedFormRegistry({
      fieldSets: [{ moduleId: 'widgets', set: SET }],
      adminForms: [{ moduleId: 'widgets', form: EDIT }],
      origins: { widgets: 'core' },
      isPresent: (id) => present.has(id),
      operatorLayer: () => ({ listAll: async () => rows }),
    });
    expect(registry.validateLayout('widget.edit', [{ key: 'name', version: 0, hidden: true }])).toEqual([{ path: 'fields.0.hidden', code: 'hidden-required-field' }]);
    expect(registry.layoutForms([row]).forms).toEqual([{ id: 'widget.edit', fieldSet: 'widget', ownerPresent: true, overrideCount: 1 }]);
    expect((await registry.effectiveForms()).response.forms[0]!.fields.find((f) => f.key === 'note')).not.toHaveProperty('label');
    rows = [row];
    registry.bumpLayoutGeneration();
    expect((await registry.effectiveForms()).response.forms[0]!.fields.find((f) => f.key === 'note')).toMatchObject({ label: { source: 'operator', text: row.labels } });
  });

  it('answers the field-rule check of an action, none for an action no writer lists (193 WP-P2)', () => {
    const registry = sealedFormRegistry({
      fieldSets: [{ moduleId: 'widgets', set: SET }],
      adminForms: [{ moduleId: 'widgets', form: EDIT }],
      origins: { widgets: 'core' },
      permissionCodes: ['widgets:rename'],
    });
    expect(registry.fieldRuleCheck('widgets.widget.update')).toBeUndefined();
  });

  it('refuses a declaration composition would refuse', () => {
    expect(() =>
      sealedFormRegistry({
        fieldSets: [{ moduleId: 'widgets', set: SET }],
        adminForms: [{ moduleId: 'widgets', form: defineAdminForm({ id: 'widget.bad', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['nope' as never] }] }) }],
        origins: { widgets: 'core' },
      }),
    ).toThrowError(/unknown-field/u);
  });
});
