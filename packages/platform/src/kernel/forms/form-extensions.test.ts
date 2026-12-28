import { describe, expect, it } from 'vitest';
import {
  FormExtensionsResponseSchema,
  PRESENTATION_OVERRIDES,
  defineAdminForm,
  defineFieldSet,
  hookableAction,
  type FieldOverride,
  type ModuleOrigin,
} from '@endora-commerce/contracts';
import { computeFormExtensions } from './form-extensions.js';
import { FormRegistry } from './registry.js';
import { sealForms, type FormSealInput } from './seal.js';

/**
 * `specs/193-admin-form-extensions/` T070 (`contracts/form-extensions-screen.md`
 * §2 – §3, FR-072, US7, D-300.68): the form-extensions read lists every sealed
 * form and every module's override on it, whatever the modules' presence, and
 * marks each module with its live state rather than dropping it.
 */

const WIDGET = defineFieldSet({
  id: 'widget',
  ownerModuleId: 'widgets',
  fields: [
    { key: 'name', type: 'string', required: true, bounds: { maxLength: 100 }, accepts: ['label', 'help', 'validation'] },
    {
      key: 'code',
      type: 'string',
      required: false,
      bounds: { maxLength: 32 },
      accepts: [...PRESENTATION_OVERRIDES, 'validation', 'requiredWhen', 'writePermission'],
      deprecatedAliases: [{ key: 'oldCode', since: '0.112.0' }],
    },
    { key: 'kind', type: 'enum', options: ['a', 'b', 'c'], required: false, accepts: [...PRESENTATION_OVERRIDES, 'validation'] },
    { key: 'note', type: 'string', required: false, accepts: ['label'] },
    // On no form: a server-enforced override of it is on no form either.
    { key: 'count', type: 'integer', required: false, accepts: ['validation'] },
  ],
});

const CREATE = defineAdminForm({
  id: 'widget.create',
  fieldSet: 'widget',
  mode: 'create',
  sections: [
    { key: 'main', keys: ['name', 'code'] },
    { key: 'more', keys: ['kind', 'note'] },
  ],
});
const EDIT = defineAdminForm({ id: 'widget.edit', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['name', 'code', 'kind', 'note'] }] });
/** The owner's field set, rendered by another module (as `customers` renders `customer_account.edit`). */
const QUICK = defineAdminForm({ id: 'widget.quickEdit', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'quick', keys: ['code', 'name'] }] });

const UPDATE = hookableAction<unknown>('widget.update', 'widget', ['beforeCommit']);
const WRITER = { on: UPDATE, mode: 'update' as const, writes: ['name', 'code', 'kind', 'note', 'count'], project: () => ({ after: {}, changed: [] }) };

const ORIGINS: Record<string, ModuleOrigin> = { widgets: 'core', widget_desk: 'core', zeta: 'deployment', acme: 'deployment', vendor_pim: 'package' };

const override = (moduleId: string, value: Omit<FieldOverride, 'reason'>) => ({ moduleId, override: { reason: 'Because.', ...value } as FieldOverride });

function input(): FormSealInput {
  return {
    fieldSets: [{ moduleId: 'widgets', set: WIDGET }],
    adminForms: [
      { moduleId: 'widgets', form: CREATE },
      { moduleId: 'widgets', form: EDIT },
      { moduleId: 'widget_desk', form: QUICK },
    ],
    formOverrides: [
      // Listed by module in code-point order: `acme` before `zeta`, though declared after.
      override('zeta', { target: 'widget.code', helpKey: 'zeta.code.help' }),
      override('acme', { target: 'widget.code', writePermission: 'acme:code', labelKey: 'acme.code.label', validation: { maxLength: 10 } }),
      // Presentation only on the create form.
      override('acme', { target: 'widget.kind', forms: ['widget.create'], hidden: true, helpKey: 'acme.kind.help' }),
      // A deprecated alias, listed under the live key.
      override('acme', { target: 'widget.oldCode', placeholderKey: 'acme.code.placeholder', forms: ['widget.edit'] }),
      override('acme', { target: 'widget.count', validation: { max: 9 } }),
      override('vendor_pim', { target: 'widget.kind', validation: { options: ['a', 'b'] } }),
    ],
    inputControls: [],
    hookableActions: [{ moduleId: 'widgets', action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] }],
    moduleDependencies: { widgets: [], widget_desk: ['widgets'], zeta: ['widgets'], acme: ['widgets'], vendor_pim: ['widgets'] },
    permissionCodes: ['acme:code'],
    formOverrideGrants: { widget: [{ moduleId: 'vendor_pim', packageName: '@vendor/pim', reason: 'PIM owns kinds.' }] },
    origins: ORIGINS,
    installedPackageNames: { vendor_pim: '@vendor/pim' },
    writers: [{ moduleId: 'widgets', set: WIDGET, writers: [WRITER] }],
    formats: [],
  };
}

const sealed = sealForms(input());
const all = () => true;
const formOf = (body: ReturnType<typeof computeFormExtensions>, id: string) => body.forms.find((form) => form.id === id)!;
const fieldOf = (body: ReturnType<typeof computeFormExtensions>, formId: string, key: string) => formOf(body, formId).fields.find((field) => field.key === key)!;

describe('computeFormExtensions (193 T070, form-extensions-screen.md §2)', () => {
  it('lists every sealed form in sealed order, its keys in declared order with their declared section and core declaration', () => {
    const body = computeFormExtensions(sealed, all);
    expect(FormExtensionsResponseSchema.parse(body)).toEqual(body);
    expect(body.forms.map((form) => [form.id, form.fieldSet, form.mode])).toEqual(sealed.forms.map((form) => [form.id, form.fieldSet, form.mode]));
    expect(body.forms.map((form) => form.id)).toEqual(['widget.create', 'widget.edit', 'widget.quickEdit']);
    expect(formOf(body, 'widget.create').fields.map((field) => [field.key, field.section])).toEqual([
      ['name', 'main'],
      ['code', 'main'],
      ['kind', 'more'],
      ['note', 'more'],
    ]);
    expect(formOf(body, 'widget.quickEdit').fields.map((field) => field.key)).toEqual(['code', 'name']);
    expect(fieldOf(body, 'widget.edit', 'name')).toEqual({
      key: 'name',
      section: 'main',
      type: 'string',
      required: true,
      accepts: ['label', 'help', 'validation'],
      overrides: [],
    });
  });

  it('names the owner and the declaring module, each with its live presence', () => {
    const body = computeFormExtensions(sealed, all);
    expect(formOf(body, 'widget.edit')).toMatchObject({ owner: { module: 'widgets', moduleEnabled: true }, declaredBy: { module: 'widgets', moduleEnabled: true } });
    expect(formOf(body, 'widget.quickEdit')).toMatchObject({ owner: { module: 'widgets', moduleEnabled: true }, declaredBy: { module: 'widget_desk', moduleEnabled: true } });
  });

  it('lists a form whose owner is off and a form whose declaring module is off, marked (§3)', () => {
    const ownerOff = computeFormExtensions(sealed, (id) => id !== 'widgets');
    expect(ownerOff.forms.map((form) => form.id)).toEqual(['widget.create', 'widget.edit', 'widget.quickEdit']);
    expect(formOf(ownerOff, 'widget.edit')).toMatchObject({ owner: { module: 'widgets', moduleEnabled: false }, declaredBy: { module: 'widgets', moduleEnabled: false } });
    // An on module's override on an off owner's form keeps its own state.
    expect(fieldOf(ownerOff, 'widget.edit', 'code').overrides.every((entry) => entry.moduleEnabled)).toBe(true);

    const deskOff = computeFormExtensions(sealed, (id) => id !== 'widget_desk');
    expect(formOf(deskOff, 'widget.quickEdit')).toMatchObject({ owner: { module: 'widgets', moduleEnabled: true }, declaredBy: { module: 'widget_desk', moduleEnabled: false } });
    expect(formOf(deskOff, 'widget.quickEdit').fields).toHaveLength(2);
  });

  it('lists an off module’s override with moduleEnabled false beside an on module’s', () => {
    const body = computeFormExtensions(sealed, (id) => id !== 'zeta');
    expect(fieldOf(body, 'widget.edit', 'code').overrides).toEqual([
      { module: 'acme', origin: 'deployment', kinds: ['label', 'placeholder', 'validation', 'writePermission'], moduleEnabled: true },
      { module: 'zeta', origin: 'deployment', kinds: ['help'], moduleEnabled: false },
    ]);
  });

  it('places presentation kinds only on the override’s forms, and server-enforced kinds on every form that shows the field', () => {
    const body = computeFormExtensions(sealed, all);
    expect(fieldOf(body, 'widget.create', 'kind').overrides).toEqual([
      { module: 'acme', origin: 'deployment', kinds: ['help', 'hidden'], moduleEnabled: true },
      { module: 'vendor_pim', origin: 'package', kinds: ['validation'], moduleEnabled: true },
    ]);
    // `acme` sets presentation kinds for the create form only: not listed on edit.
    expect(fieldOf(body, 'widget.edit', 'kind').overrides).toEqual([{ module: 'vendor_pim', origin: 'package', kinds: ['validation'], moduleEnabled: true }]);
    // On the quick form, `acme`'s code label (every form) and its server kinds; not its edit-only placeholder.
    expect(fieldOf(body, 'widget.quickEdit', 'code').overrides).toEqual([
      { module: 'acme', origin: 'deployment', kinds: ['label', 'validation', 'writePermission'], moduleEnabled: true },
      { module: 'zeta', origin: 'deployment', kinds: ['help'], moduleEnabled: true },
    ]);
  });

  it('groups one entry per module, kinds in FIELD_OVERRIDE_KINDS order, modules in code-point order', () => {
    const entries = fieldOf(computeFormExtensions(sealed, all), 'widget.edit', 'code').overrides;
    expect(entries.map((entry) => entry.module)).toEqual(['acme', 'zeta']);
    expect(entries[0]!.kinds).toEqual(['label', 'placeholder', 'validation', 'writePermission']);
  });

  it('lists an override targeting a deprecated alias under the live key', () => {
    const body = computeFormExtensions(sealed, all);
    expect(fieldOf(body, 'widget.edit', 'code').overrides[0]!.kinds).toContain('placeholder');
    expect(formOf(body, 'widget.edit').fields.some((field) => field.key === 'oldCode')).toBe(false);
  });

  it('carries a package override’s origin as package', () => {
    const entry = fieldOf(computeFormExtensions(sealed, all), 'widget.edit', 'kind').overrides[0]!;
    expect(entry).toMatchObject({ module: 'vendor_pim', origin: 'package' });
  });

  it('lists no override on a key that no form shows', () => {
    const body = computeFormExtensions(sealed, all);
    expect(body.forms.flatMap((form) => form.fields.map((field) => field.key))).not.toContain('count');
  });
});

describe('FormRegistry.formExtensions (193 T070, form-extensions-screen.md §1)', () => {
  it('answers { forms: [] } before the seal', () => {
    expect(new FormRegistry({ permissionChecker: () => undefined }).formExtensions()).toEqual({ forms: [] });
  });

  it('reads presence live: flipping it between two calls changes moduleEnabled with no rebuild', () => {
    const present = new Set(Object.keys(ORIGINS));
    const registry = new FormRegistry({ permissionChecker: () => undefined, isPresent: (id) => present.has(id) });
    registry.registerFieldSets('widgets', [{ set: WIDGET, writers: [WRITER] }]);
    const { writers: _writers, formats: _formats, ...declarations } = input();
    registry.seal(declarations);
    const before = registry.formExtensions();
    expect(before.forms[0]!.owner.moduleEnabled).toBe(true);
    present.delete('widgets');
    present.delete('acme');
    const after = registry.formExtensions();
    expect(after.forms.map((form) => form.id)).toEqual(before.forms.map((form) => form.id));
    expect(after.forms[0]!.owner.moduleEnabled).toBe(false);
    expect(after.forms[1]!.fields.find((field) => field.key === 'code')!.overrides.find((entry) => entry.module === 'acme')!.moduleEnabled).toBe(false);
  });
});

describe('computeFormExtensions lists member overrides under their family (193 T065b, D-300.83)', () => {
  const ITEM = defineFieldSet({
    id: 'item',
    ownerModuleId: 'items',
    fields: [
      { key: 'name', type: 'string', required: false, accepts: ['label'] },
      { key: 'attributeValues.*', type: 'string', required: false, accepts: ['label', 'help', 'position'] },
    ],
  });
  const ITEM_EDIT = defineAdminForm({
    id: 'item.edit',
    fieldSet: 'item',
    mode: 'edit',
    sections: [
      { key: 'main', keys: ['name'] },
      { key: 'attributes', keys: ['attributeValues.*'] },
    ],
  });
  const ITEM_QUICK = defineAdminForm({ id: 'item.quick', fieldSet: 'item', mode: 'edit', sections: [{ key: 'main', keys: ['name'] }] });
  const body = (isPresent: (id: string) => boolean = all) =>
    computeFormExtensions(
      sealForms({
        fieldSets: [{ moduleId: 'items', set: ITEM }],
        adminForms: [
          { moduleId: 'items', form: ITEM_EDIT },
          { moduleId: 'items', form: ITEM_QUICK },
        ],
        formOverrides: [
          override('zeta', { target: 'item.attributeValues.size', helpKey: 'zeta.size.help' }),
          override('acme', { target: 'item.attributeValues.size', labelKey: 'acme.size.label', forms: ['item.edit'] }),
          override('acme', { target: 'item.attributeValues.color', position: { after: 'attributeValues.size' } }),
          override('acme', { target: 'item.attributeValues.*', labelKey: 'acme.attributes.label' }),
        ],
        inputControls: [],
        hookableActions: [],
        moduleDependencies: { items: [], zeta: ['items'], acme: ['items'] },
        permissionCodes: [],
        origins: { items: 'core', zeta: 'deployment', acme: 'deployment' },
        installedPackageNames: {},
        writers: [],
        formats: [],
      }),
      isPresent,
    );

  it('lists each overridden member on the family’s entry, by key, grouped per module, whatever its presence', () => {
    const response = body((id) => id !== 'zeta');
    expect(FormExtensionsResponseSchema.safeParse(response).success).toBe(true);
    const family = fieldOf(response, 'item.edit', 'attributeValues.*');
    expect(family.overrides).toEqual([{ module: 'acme', origin: 'deployment', kinds: ['label'], moduleEnabled: true }]);
    expect(family.members).toEqual([
      { key: 'attributeValues.color', overrides: [{ module: 'acme', origin: 'deployment', kinds: ['position'], moduleEnabled: true }] },
      {
        key: 'attributeValues.size',
        overrides: [
          { module: 'acme', origin: 'deployment', kinds: ['label'], moduleEnabled: true },
          { module: 'zeta', origin: 'deployment', kinds: ['help'], moduleEnabled: false },
        ],
      },
    ]);
  });

  it('has no members on a key that is not a family, nor on a form that does not show the family', () => {
    const response = body();
    expect(fieldOf(response, 'item.edit', 'name')).not.toHaveProperty('members');
    expect(formOf(response, 'item.quick').fields.every((field) => !('members' in field))).toBe(true);
  });
});
