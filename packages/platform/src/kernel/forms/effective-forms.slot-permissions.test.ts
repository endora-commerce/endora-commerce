import { describe, expect, it } from 'vitest';
import { defineAdminForm, defineFieldSet, hookableAction } from '@endora-commerce/contracts';
import { FormRegistry } from './registry.js';
import type { FormDeclarationsInput } from './seal.js';

/**
 * Issue #2099 (`specs/193-admin-form-extensions/` D-300.91,
 * `contracts/field-overrides.md` §2): the effective forms serve each slot's
 * write permission — the code its module's `fieldSlotHook({ writePermissions })`
 * names — as `forms[].slotPermissions`, the one source the admin kit renders a
 * slot read-only from. Presence applies: an off module's entries are absent.
 */

const SET = defineFieldSet({
  id: 'widget',
  ownerModuleId: 'widgets',
  fields: [{ key: 'name', type: 'string', required: false, accepts: ['label'] }],
});
const OTHER = defineFieldSet({
  id: 'gadget',
  ownerModuleId: 'widgets',
  fields: [{ key: 'name', type: 'string', required: false, accepts: ['label'] }],
});
const WIDGET_EDIT = defineAdminForm({ id: 'widget.edit', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['name'] }] });
const WIDGET_CREATE = defineAdminForm({ id: 'widget.create', fieldSet: 'widget', mode: 'create', sections: [{ key: 'main', keys: ['name'] }] });
const GADGET_EDIT = defineAdminForm({ id: 'gadget.edit', fieldSet: 'gadget', mode: 'edit', sections: [{ key: 'main', keys: ['name'] }] });
const UPDATE = hookableAction<unknown>('widget.update', 'widget', ['beforeCommit']);
const GADGET_UPDATE = hookableAction<unknown>('widget.gadget_update', 'gadget', ['beforeCommit']);

const DECLARATIONS: FormDeclarationsInput = {
  fieldSets: [
    { moduleId: 'widgets', set: SET },
    { moduleId: 'widgets', set: OTHER },
  ],
  adminForms: [
    { moduleId: 'widgets', form: WIDGET_EDIT },
    { moduleId: 'widgets', form: WIDGET_CREATE },
    { moduleId: 'widgets', form: GADGET_EDIT },
  ],
  formOverrides: [],
  inputControls: [],
  hookableActions: [
    { moduleId: 'widgets', action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] },
    { moduleId: 'widgets', action: 'widget.gadget_update', objectType: 'gadget', phases: ['beforeCommit'] },
  ],
  moduleDependencies: { widgets: [], zeta: ['widgets'], acme: ['widgets'] },
  permissionCodes: ['acme:erp', 'zeta:code'],
  permissionsByModule: { widgets: [], acme: ['acme:erp'], zeta: ['zeta:code'] },
};

function registry(options: { present?: (moduleId: string) => boolean; slots?: boolean } = {}): FormRegistry {
  const forms = new FormRegistry({ permissionChecker: () => undefined, ...(options.present === undefined ? {} : { isPresent: options.present }) });
  const writer = (on: typeof UPDATE) => ({ on, mode: 'update' as const, writes: ['name'], project: () => ({ after: {}, changed: [] }) });
  forms.registerFieldSets('widgets', [
    { set: SET, writers: [writer(UPDATE)] },
    { set: OTHER, writers: [writer(GADGET_UPDATE)] },
  ]);
  if (options.slots !== false) {
    forms.registerSlotWritePermissions('zeta', ['widget.update'], { code: 'zeta:code' });
    forms.registerSlotWritePermissions('acme', ['widget.update'], { erp: 'acme:erp' });
  }
  forms.seal({ ...DECLARATIONS, origins: { widgets: 'core', acme: 'deployment', zeta: 'deployment' }, installedPackageNames: {} });
  return forms;
}

const slotPermissionsOf = async (forms: FormRegistry, formId: string) =>
  (await forms.effectiveForms()).response.forms.find((form) => form.id === formId)?.slotPermissions;

describe('effective forms — slotPermissions (#2099, D-300.91)', () => {
  it('serves every form of the field set its hooked writers write, sorted by wire key', async () => {
    const forms = registry();
    const expected = [
      { key: 'acme.erp', writePermission: 'acme:erp' },
      { key: 'zeta.code', writePermission: 'zeta:code' },
    ];
    expect(await slotPermissionsOf(forms, 'widget.edit')).toEqual(expected);
    expect(await slotPermissionsOf(forms, 'widget.create')).toEqual(expected);
  });

  it('omits the key on a form of a field set no slot hook writes', async () => {
    const response = (await registry().effectiveForms()).response;
    expect(response.forms.find((form) => form.id === 'gadget.edit')).not.toHaveProperty('slotPermissions');
  });

  it('leaves out an off module’s entries, and the key when none is left', async () => {
    expect(await slotPermissionsOf(registry({ present: (id) => id !== 'acme' }), 'widget.edit')).toEqual([{ key: 'zeta.code', writePermission: 'zeta:code' }]);
    const allOff = (await registry({ present: (id) => id === 'widgets' }).effectiveForms()).response;
    expect(allOff.forms.find((form) => form.id === 'widget.edit')).not.toHaveProperty('slotPermissions');
  });

  it('omits the key when no hook names a write permission', async () => {
    const response = (await registry({ slots: false }).effectiveForms()).response;
    for (const form of response.forms) expect(form).not.toHaveProperty('slotPermissions');
  });

  it('refuses a registration after the seal', () => {
    expect(() => registry().registerSlotWritePermissions('acme', ['widget.update'], { erp: 'acme:erp' })).toThrow(/sealed/);
  });
});
