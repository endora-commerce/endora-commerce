import { describe, expect, it } from 'vitest';
import { defineAdminForm, defineFieldSet, hookableAction, type FormLayoutOverrideRow } from '@endora-commerce/contracts';
import type { CommandActor } from '@endora-commerce/platform/commands';
import type { FieldSetRegistration } from '@endora-commerce/platform/kernel';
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

describe('sealedFormRegistry — the field-rule check (193 WP-P2)', () => {
  const RULED = defineFieldSet({
    id: 'widget',
    ownerModuleId: 'widgets',
    fields: [{ key: 'code', type: 'string', required: false, bounds: { maxLength: 32 }, accepts: ['validation', 'writePermission'] }],
  });
  const UPDATE = hookableAction<{ code: string }>('widget.update', 'widget', ['beforeCommit']);
  const registration: FieldSetRegistration = {
    set: RULED,
    writers: [{ on: UPDATE, mode: 'update', writes: ['code'], project: (data) => ({ after: data as Record<string, unknown>, changed: ['code'] }) }],
  };
  const ADMIN = { actorAdminUserId: 'admin-1', impersonatedCustomerAccountId: null, kind: 'admin' } as CommandActor;

  function check(granted: readonly string[]) {
    const registry = sealedFormRegistry({
      fieldSets: [{ moduleId: 'widgets', set: RULED }],
      adminForms: [],
      formOverrides: [{ moduleId: 'acme', override: { target: 'widget.code', writePermission: 'widgets:configure', reason: 'Codes are set by the team.' } }],
      origins: { widgets: 'core', acme: 'deployment' },
      moduleDependencies: { acme: ['widgets'] },
      writers: [{ moduleId: 'widgets', registration }],
      hookableActions: [{ moduleId: 'widgets', action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] }],
      permissionCodes: ['widgets:configure'],
      permissionChecker: () => ({ hasPermission: async (_admin: string, code: string) => granted.includes(code) }) as never,
    });
    const ruleCheck = registry.fieldRuleCheck('widget.update');
    expect(ruleCheck).toBeTypeOf('function');
    return ruleCheck!({ action: 'widget.update', objectType: 'widget', objectId: 'w-1', data: { code: 'A' }, actor: ADMIN, buyerSelfService: false });
  }

  it('answers the check the bus runs, holding a writePermission against the given checker', async () => {
    await expect(check([])).rejects.toMatchObject({ statusCode: 403, code: 'FIELD_WRITE_FORBIDDEN' });
    await expect(check(['widgets:configure'])).resolves.toBeUndefined();
  });
});
