import { describe, expect, it } from 'vitest';
import {
  EffectiveFormsResponseSchema,
  FormLayoutDetailSchema,
  FormLayoutListResponseSchema,
  PRESENTATION_OVERRIDES,
  SLOT_OPERATOR_KINDS,
  defineAdminForm,
  defineFieldSet,
  type FieldOverride,
  type FormLayoutFieldInput,
  type FormLayoutOverrideRow,
  type ModuleOrigin,
} from '@endora-commerce/contracts';
import { computeEffectiveForms } from './effective-forms.js';
import { honouredPosition } from './layout-rows.js';
import { operatorLayoutDetail, operatorLayoutForms, operatorLayoutRekeys, validateOperatorLayout } from './operator-layout.js';
import { FormRegistry } from './registry.js';
import { sealForms, type FormSealInput } from './seal.js';

/**
 * `specs/193-admin-form-extensions/` WP-L1 (T056 – T058, T089, T094;
 * FR-091 – FR-094, FR-098, FR-099, D-300.12, D-300.17;
 * `contracts/operator-form-layout.md` §2 – §3, `field-overrides.md` §2): the
 * platform half of the operator layer — what `custom_fields.form_layout.set`
 * refuses, what the screen's detail and list answer, which alias rows the boot
 * `rekey` rewrites, and the slot rows the effective forms serve.
 */

const SET = defineFieldSet({
  id: 'widget',
  ownerModuleId: 'widgets',
  fields: [
    { key: 'name', type: 'string', required: true, bounds: { maxLength: 100 }, accepts: ['label', 'help', 'placeholder', 'position', 'readOnly', 'validation'] },
    {
      key: 'code',
      type: 'string',
      required: false,
      bounds: { maxLength: 32 },
      accepts: [...PRESENTATION_OVERRIDES, 'validation'],
      deprecatedAliases: [{ key: 'sku', since: '0.113.0' }],
    },
    { key: 'kind', type: 'enum', options: ['a', 'b'], required: false, accepts: [...PRESENTATION_OVERRIDES] },
    { key: 'note', type: 'string', required: false, accepts: ['label'] },
    { key: 'vat', type: 'string', required: false, accepts: [...PRESENTATION_OVERRIDES, 'validation'] },
    { key: 'attributeValues.*', type: 'string', required: false, accepts: ['label', 'hidden'] },
    // Required, and inviting neither hidden nor readOnly (D-300.45).
    { key: 'ref', type: 'string', required: true, accepts: ['label'] },
  ],
});
const CREATE = defineAdminForm({
  id: 'widget.create',
  fieldSet: 'widget',
  mode: 'create',
  sections: [
    { key: 'main', keys: ['name', 'code', 'vat'] },
    { key: 'more', keys: ['kind', 'note', 'attributeValues.*', 'ref'] },
  ],
});
const EDIT = defineAdminForm({ id: 'widget.edit', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['name', 'code', 'kind', 'note', 'vat'] }] });
const ORIGINS: Record<string, ModuleOrigin> = { widgets: 'core', acme: 'deployment', acme_erp: 'deployment', custom_fields: 'core' };

const override = (moduleId: string, value: Omit<FieldOverride, 'reason'>) => ({ moduleId, override: { reason: 'Because.', ...value } as FieldOverride });

function sealInput(): FormSealInput {
  return {
    fieldSets: [{ moduleId: 'widgets', set: SET }],
    adminForms: [
      { moduleId: 'widgets', form: CREATE },
      { moduleId: 'widgets', form: EDIT },
    ],
    formOverrides: [
      override('acme', { target: 'widget.code', labelKey: 'widget.code.label', readOnly: true }),
      override('acme', { target: 'widget.kind', hidden: true, position: { section: 'main' }, forms: ['widget.create'] }),
      // `vat` is tightened to required: effectively required on the create form (D-300.12).
      override('acme', { target: 'widget.vat', validation: { required: true } }),
    ],
    inputControls: [],
    hookableActions: [],
    moduleDependencies: { widgets: [], acme: ['widgets'], acme_erp: ['widgets'], custom_fields: [] },
    permissionCodes: [],
    origins: ORIGINS,
    installedPackageNames: {},
    writers: [],
    formats: [],
  };
}

// `vat` accepts `validation`, so it needs a registered writer to seal.
function sealed() {
  const input = sealInput();
  return sealForms({
    ...input,
    hookableActions: [{ moduleId: 'widgets', action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] }],
    writers: [
      {
        moduleId: 'widgets',
        set: SET,
        writers: [
          {
            on: { action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] } as never,
            mode: 'update',
            writes: ['name', 'code', 'vat'],
            project: () => ({ after: {}, changed: [] }),
          },
        ],
      },
    ],
  });
}

const row = (value: Partial<FormLayoutOverrideRow> & Pick<FormLayoutOverrideRow, 'formId' | 'fieldKey'>): FormLayoutOverrideRow => ({
  id: `row-${value.formId}-${value.fieldKey}`,
  labels: null,
  helps: null,
  placeholders: null,
  section: null,
  before: null,
  after: null,
  hidden: false,
  readOnly: false,
  version: 1,
  updatedAt: new Date('2026-11-28T00:00:00Z'),
  ...value,
});

const BOTH = { en: 'Text', pl: 'Tekst' };
const all = (): boolean => true;
const field = (value: Partial<FormLayoutFieldInput> & Pick<FormLayoutFieldInput, 'key'>): FormLayoutFieldInput => ({ version: 0, ...value });
const validate = (formId: string, fields: FormLayoutFieldInput[], isPresent: (id: string) => boolean = all) =>
  validateOperatorLayout(sealed(), isPresent, formId, fields);

describe('validateOperatorLayout — what `set` refuses (T056, T089, FR-091, FR-092)', () => {
  it('accepts every operator kind a field accepts', () => {
    expect(validate('widget.edit', [field({ key: 'note', labels: BOTH }), field({ key: 'kind', helps: BOTH, placeholders: BOTH, position: { after: 'name' }, hidden: true, readOnly: true })])).toEqual([]);
  });

  it('unknown-form', () => {
    expect(validate('widget.nope', [field({ key: 'name', labels: BOTH })])).toEqual([{ path: 'formId', code: 'unknown-form' }]);
  });

  it('unknown-field: a key the form does not show, an alias, or a slot of a module that is not composed', () => {
    expect(validate('widget.edit', [field({ key: 'nope', labels: BOTH })])).toEqual([{ path: 'fields.0.key', code: 'unknown-field' }]);
    expect(validate('widget.edit', [field({ key: 'sku', labels: BOTH })])).toEqual([{ path: 'fields.0.key', code: 'unknown-field' }]);
    expect(validate('widget.edit', [field({ key: 'ghost.code', labels: BOTH })])).toEqual([{ path: 'fields.0.key', code: 'unknown-field' }]);
    // `attributeValues.*` is on the create form only.
    expect(validate('widget.edit', [field({ key: 'attributeValues.color', labels: BOTH })])).toEqual([{ path: 'fields.0.key', code: 'unknown-field' }]);
    expect(validate('widget.create', [field({ key: 'attributeValues.color', labels: BOTH })])).toEqual([]);
  });

  it('override-not-accepted: a kind outside the field’s accepts', () => {
    expect(validate('widget.edit', [field({ key: 'note', helps: BOTH, readOnly: true })])).toEqual([
      { path: 'fields.0.help', code: 'override-not-accepted' },
      { path: 'fields.0.readOnly', code: 'override-not-accepted' },
    ]);
  });

  it('hidden-required-field: hidden on a core-required field, on any form (which never accepts it)', () => {
    expect(validate('widget.edit', [field({ key: 'name', hidden: true })])).toEqual([{ path: 'fields.0.hidden', code: 'hidden-required-field' }]);
  });

  it('required-not-fillable: hidden or readOnly on an effectively required create-form field, with no exemption (D-300.12)', () => {
    expect(validate('widget.create', [field({ key: 'name', readOnly: true })])).toEqual([{ path: 'fields.0.readOnly', code: 'required-not-fillable' }]);
    expect(validate('widget.create', [field({ key: 'vat', hidden: true, readOnly: true })])).toEqual([
      { path: 'fields.0.hidden', code: 'required-not-fillable' },
      { path: 'fields.0.readOnly', code: 'required-not-fillable' },
    ]);
    // On an edit form a read-only field is fillable by nothing and required by nothing.
    expect(validate('widget.edit', [field({ key: 'vat', hidden: true, readOnly: true })])).toEqual([]);
    // The tightening binds while its module is present.
    expect(validate('widget.create', [field({ key: 'vat', hidden: true })], (id) => id !== 'acme')).toEqual([]);
  });

  it('one code per path, in the order D-300.45 rules: hidden-required-field, then override-not-accepted, then required-not-fillable', () => {
    // `ref` is required on create, and accepts neither kind.
    expect(validate('widget.create', [field({ key: 'ref', hidden: true, readOnly: true })])).toEqual([
      { path: 'fields.0.hidden', code: 'hidden-required-field' },
      { path: 'fields.0.readOnly', code: 'override-not-accepted' },
    ]);
    // `vat` accepts both and is required on create: required-not-fillable.
    expect(validate('widget.create', [field({ key: 'vat', readOnly: true })])).toEqual([{ path: 'fields.0.readOnly', code: 'required-not-fillable' }]);
  });

  it('unknown-field and unknown-section on a position', () => {
    expect(validate('widget.edit', [field({ key: 'kind', position: { after: 'nope' } })])).toEqual([{ path: 'fields.0.position', code: 'unknown-field' }]);
    expect(validate('widget.edit', [field({ key: 'kind', position: { before: 'kind' } })])).toEqual([{ path: 'fields.0.position', code: 'unknown-field' }]);
    expect(validate('widget.edit', [field({ key: 'kind', position: { section: 'more' } })])).toEqual([{ path: 'fields.0.position', code: 'unknown-section' }]);
    // An anchor wins over a section: the section is not judged.
    expect(validate('widget.edit', [field({ key: 'kind', position: { section: 'more', after: 'name' } })])).toEqual([]);
  });

  it('language-missing and too-long, per kind', () => {
    // English alone is enough, and any other language may join it (issue #2599).
    expect(validate('widget.edit', [field({ key: 'kind', labels: { en: 'Kind' }, helps: { en: 'Kind', de: 'Art' } })])).toEqual([]);
    expect(validate('widget.edit', [field({ key: 'kind', labels: { pl: 'Rodzaj', de: 'Art' }, helps: { en: ' ', pl: 'x' } })])).toEqual([
      { path: 'fields.0.label', code: 'language-missing' },
      { path: 'fields.0.help', code: 'language-missing' },
    ]);
    expect(
      validate('widget.edit', [
        field({ key: 'kind', labels: { en: 'x'.repeat(201), pl: 'ok' }, helps: { en: 'x'.repeat(280), pl: 'ok' }, placeholders: { en: 'ok', de: 'x'.repeat(201) } }),
      ]),
    ).toEqual([
      { path: 'fields.0.label', code: 'too-long' },
      { path: 'fields.0.placeholder', code: 'too-long' },
    ]);
  });

  describe('slot keys (D-300.17)', () => {
    it('admits a composed module’s slot key with the slot kinds, present or not', () => {
      expect(validate('widget.edit', [field({ key: 'acme_erp.code', labels: BOTH, helps: BOTH, position: { after: 'name' }, hidden: true })])).toEqual([]);
      expect(validate('widget.edit', [field({ key: 'acme_erp.code', hidden: true })], (id) => id !== 'acme_erp')).toEqual([]);
    });

    it('refuses placeholder and readOnly on a slot', () => {
      expect(validate('widget.edit', [field({ key: 'acme_erp.code', placeholders: BOTH, readOnly: true })])).toEqual([
        { path: 'fields.0.placeholder', code: 'override-not-accepted' },
        { path: 'fields.0.readOnly', code: 'override-not-accepted' },
      ]);
    });

    it('anchors a slot on a core key or a section of the form only', () => {
      expect(validate('widget.edit', [field({ key: 'acme_erp.code', position: { after: 'acme_erp.other' } })])).toEqual([{ path: 'fields.0.position', code: 'unknown-field' }]);
      expect(validate('widget.edit', [field({ key: 'acme_erp.code', position: { section: 'more' } })])).toEqual([{ path: 'fields.0.position', code: 'unknown-section' }]);
      expect(validate('widget.edit', [field({ key: 'acme_erp.code', position: { section: 'more', before: 'name' } })])).toEqual([]);
    });

    it('needs no required-ness check for hidden on a slot, even on a create form', () => {
      expect(validate('widget.create', [field({ key: 'acme_erp.code', hidden: true })])).toEqual([]);
    });
  });
});

describe('operatorLayoutForms — the list (T058)', () => {
  it('lists every declared form with presence and its row count', () => {
    const rows = [row({ formId: 'widget.edit', fieldKey: 'note' }), row({ formId: 'widget.edit', fieldKey: 'kind' }), row({ formId: 'other.form', fieldKey: 'x' })];
    const listed = operatorLayoutForms(sealed(), (id) => id !== 'widgets', rows);
    expect(FormLayoutListResponseSchema.parse(listed)).toEqual({
      forms: [
        { id: 'widget.create', fieldSet: 'widget', ownerPresent: false, overrideCount: 0 },
        { id: 'widget.edit', fieldSet: 'widget', ownerPresent: false, overrideCount: 2 },
      ],
    });
  });
});

describe('operatorLayoutDetail — one form (T057, T058, FR-094, FR-098, FR-099)', () => {
  const detail = (formId: string, rows: FormLayoutOverrideRow[], isPresent: (id: string) => boolean = all) => {
    const answer = operatorLayoutDetail(sealed(), isPresent, formId, rows);
    return answer === undefined ? undefined : FormLayoutDetailSchema.parse(answer);
  };
  const entry = (answer: ReturnType<typeof detail>, key: string) => answer!.fields.find((f) => f.key === key)!;

  it('is undefined for a form nobody declares', () => {
    expect(detail('widget.nope', [])).toBeUndefined();
  });

  it('carries the core, code and operator layers, accepts and locks', () => {
    const answer = detail('widget.create', [row({ formId: 'widget.create', fieldKey: 'code', labels: BOTH })]);
    expect(answer!.sections).toEqual([
      { key: 'main', keys: ['name', 'code', 'vat'] },
      { key: 'more', keys: ['kind', 'note', 'attributeValues.*', 'ref'] },
    ]);
    const code = entry(answer, 'code');
    expect(code.core).toEqual({ section: 'main', required: false });
    expect(code.code).toEqual([
      { module: 'acme', origin: 'deployment', kinds: ['label', 'readOnly'], values: { label: { source: 'code', module: 'acme', key: 'widget.code.label' }, readOnly: true } },
    ]);
    expect(code.operator).toMatchObject({ fieldKey: 'code', labels: BOTH, updatedAt: '2026-11-28T00:00:00.000Z' });
    expect(code.accepts).toEqual(['label', 'help', 'placeholder', 'position', 'hidden', 'readOnly']);
    expect(code.locks).toEqual([{ kind: 'readOnly', reason: 'code-read-only' }]);
    expect(code.status).toBe('active');

    expect(entry(answer, 'name').locks).toEqual([
      { kind: 'hidden', reason: 'required' },
      { kind: 'readOnly', reason: 'not-fillable' },
    ]);
    expect(entry(answer, 'vat').locks).toEqual([
      { kind: 'hidden', reason: 'not-fillable' },
      { kind: 'readOnly', reason: 'not-fillable' },
    ]);
    expect(entry(answer, 'kind').locks).toEqual([{ kind: 'hidden', reason: 'code-hidden' }]);
    expect(entry(answer, 'note').locks.map((lock) => [lock.kind, lock.reason])).toEqual([
      ['help', 'not-accepted'],
      ['placeholder', 'not-accepted'],
      ['position', 'not-accepted'],
      ['hidden', 'not-accepted'],
      ['readOnly', 'not-accepted'],
    ]);
    expect(entry(answer, 'note').operator).toBeNull();
  });

  it('owner-absent: the field set’s owner or the form’s module is off; the row is kept', () => {
    const rows = [row({ formId: 'widget.edit', fieldKey: 'note', labels: BOTH })];
    expect(detail('widget.edit', rows, (id) => id !== 'widgets')!.ownerPresent).toBe(false);
    expect(entry(detail('widget.edit', rows, (id) => id !== 'widgets'), 'note').status).toBe('owner-absent');
  });

  it('orphaned: a row on a key the form no longer has, listed with core null', () => {
    const answer = detail('widget.edit', [row({ formId: 'widget.edit', fieldKey: 'removed', labels: BOTH })]);
    expect(entry(answer, 'removed')).toMatchObject({ core: null, code: [], accepts: [], locks: [], status: 'orphaned' });
  });

  it('no-longer-accepted: a row holding a kind the field no longer accepts', () => {
    const answer = detail('widget.edit', [row({ formId: 'widget.edit', fieldKey: 'note', helps: BOTH })]);
    expect(entry(answer, 'note').status).toBe('no-longer-accepted');
  });

  it('no-longer-accepted: hidden or readOnly on a field a present module has since made required on create (D-300.12)', () => {
    const rows = [row({ formId: 'widget.create', fieldKey: 'vat', hidden: true })];
    expect(entry(detail('widget.create', rows, (id) => id !== 'acme'), 'vat').status).toBe('active');
    expect(entry(detail('widget.create', rows), 'vat').status).toBe('no-longer-accepted');
  });

  it('a row on an alias whose live key has a row of its own is orphaned at once (D-300.47)', () => {
    const rows = [row({ formId: 'widget.edit', fieldKey: 'sku', labels: BOTH }), row({ formId: 'widget.edit', fieldKey: 'code', labels: BOTH })];
    const answer = detail('widget.edit', rows);
    expect(entry(answer, 'sku')).toMatchObject({ core: null, status: 'orphaned' });
    expect(entry(answer, 'code')).toMatchObject({ status: 'active' });
  });

  it('position-fallback: an anchor the form does not show, or a section it does not declare', () => {
    const answer = detail('widget.edit', [
      row({ formId: 'widget.edit', fieldKey: 'kind', after: 'gone' }),
      row({ formId: 'widget.edit', fieldKey: 'vat', section: 'gone' }),
      row({ formId: 'widget.edit', fieldKey: 'code', after: 'name' }),
    ]);
    expect(entry(answer, 'kind').notices).toEqual(['position-fallback']);
    expect(entry(answer, 'vat').notices).toEqual(['position-fallback']);
    expect(entry(answer, 'code').notices).toEqual([]);
  });

  describe('slot rows (D-300.17)', () => {
    it('are listed apart with all four slot kinds, and their status is the server’s', () => {
      const rows = [
        row({ formId: 'widget.edit', fieldKey: 'acme_erp.code', labels: BOTH }),
        row({ formId: 'widget.edit', fieldKey: 'acme_erp.tier', placeholders: BOTH }),
        row({ formId: 'widget.edit', fieldKey: 'acme_erp.lost', after: 'gone' }),
      ];
      const answer = detail('widget.edit', rows);
      expect(answer!.slots.map((slot) => [slot.key, slot.status, slot.notices])).toEqual([
        ['acme_erp.code', 'active', []],
        ['acme_erp.lost', 'active', ['position-fallback']],
        ['acme_erp.tier', 'no-longer-accepted', []],
      ]);
      for (const slot of answer!.slots) expect(slot.accepts).toEqual([...SLOT_OPERATOR_KINDS]);
      expect(answer!.fields.some((f) => f.key.startsWith('acme_erp.'))).toBe(false);
    });

    it('are owner-absent while the slot’s module is off', () => {
      const answer = detail('widget.edit', [row({ formId: 'widget.edit', fieldKey: 'acme_erp.code', hidden: true })], (id) => id !== 'acme_erp');
      expect(answer!.slots[0]!.status).toBe('owner-absent');
    });

    it('a slot key of a module that is not composed is orphaned, like a removed core key', () => {
      const answer = detail('widget.edit', [row({ formId: 'widget.edit', fieldKey: 'ghost.code', hidden: true })]);
      expect(answer!.slots).toEqual([]);
      expect(entry(answer, 'ghost.code').status).toBe('orphaned');
    });
  });
});

describe('operatorLayoutRekeys — the boot rewrite of alias rows (T057, FR-099)', () => {
  it('names each row on a live alias, once per row, and nothing on a second pass', () => {
    const rows = [row({ formId: 'widget.edit', fieldKey: 'sku', labels: BOTH }), row({ formId: 'widget.create', fieldKey: 'sku', hidden: true }), row({ formId: 'widget.edit', fieldKey: 'note' })];
    expect(operatorLayoutRekeys(sealed(), rows)).toEqual([
      { formId: 'widget.create', from: 'sku', to: 'code' },
      { formId: 'widget.edit', from: 'sku', to: 'code' },
    ]);
    const rewritten = rows.map((r) => (r.fieldKey === 'sku' ? { ...r, fieldKey: 'code' } : r));
    expect(operatorLayoutRekeys(sealed(), rewritten)).toEqual([]);
  });

  it('leaves an alias row alone when the live key already has a row: that row wins', () => {
    const rows = [row({ formId: 'widget.edit', fieldKey: 'sku', labels: BOTH }), row({ formId: 'widget.edit', fieldKey: 'code', labels: BOTH })];
    expect(operatorLayoutRekeys(sealed(), rows)).toEqual([]);
  });
});

describe('the effective forms serve slot rows (T094, field-overrides.md §2)', () => {
  const formOf = (rows: FormLayoutOverrideRow[], isPresent: (id: string) => boolean = all, id = 'widget.edit') =>
    EffectiveFormsResponseSchema.parse(computeEffectiveForms(sealed(), isPresent, rows)).forms.find((form) => form.id === id);

  it('has no slots array when no slot row exists', () => {
    expect(formOf([row({ formId: 'widget.edit', fieldKey: 'note', labels: BOTH })])).not.toHaveProperty('slots');
  });

  it('serves a present module’s slot row with operator text, position and hidden', () => {
    const form = formOf([row({ formId: 'widget.edit', fieldKey: 'acme_erp.code', labels: BOTH, helps: BOTH, after: 'name', hidden: true })]);
    expect(form!.slots).toEqual([
      {
        key: 'acme_erp.code',
        label: { source: 'operator', text: BOTH },
        help: { source: 'operator', text: BOTH },
        position: { after: 'name' },
        hidden: true,
        operatorKinds: ['label', 'help', 'position', 'hidden'],
      },
    ]);
  });

  it('before or after wins over section', () => {
    const form = formOf([row({ formId: 'widget.edit', fieldKey: 'acme_erp.code', section: 'main', before: 'kind' })]);
    expect(form!.slots![0]!.position).toEqual({ before: 'kind' });
  });

  it('drops a position the form cannot honour (position-fallback), and keeps the rest of the row', () => {
    const form = formOf([
      row({ formId: 'widget.edit', fieldKey: 'acme_erp.code', after: 'gone', hidden: true }),
      row({ formId: 'widget.edit', fieldKey: 'acme_erp.tier', section: 'gone', labels: BOTH }),
    ]);
    expect(form!.slots).toEqual([
      { key: 'acme_erp.code', hidden: true, operatorKinds: ['position', 'hidden'] },
      { key: 'acme_erp.tier', label: { source: 'operator', text: BOTH }, hidden: false, operatorKinds: ['label', 'position'] },
    ]);
  });

  it('does not serve a slot row of an absent module, or one holding a kind outside the slot kinds', () => {
    expect(formOf([row({ formId: 'widget.edit', fieldKey: 'acme_erp.code', hidden: true })], (id) => id !== 'acme_erp')).not.toHaveProperty('slots');
    expect(formOf([row({ formId: 'widget.edit', fieldKey: 'acme_erp.code', readOnly: true })])).not.toHaveProperty('slots');
  });

  it('ignores an operator hide or read-only on a create-form field a present module makes required, and serves it again when the module is off (D-300.51)', () => {
    const vatWith = (value: Partial<FormLayoutOverrideRow>) => {
      const rows = [row({ formId: 'widget.create', fieldKey: 'vat', labels: BOTH, ...value })];
      return (isPresent: (id: string) => boolean) => formOf(rows, isPresent, 'widget.create')!.fields.find((f) => f.key === 'vat')!;
    };
    const hidden = vatWith({ hidden: true });
    expect(hidden((id) => id !== 'acme')).toMatchObject({ hidden: true, operatorKinds: ['label', 'hidden'] });
    expect(hidden(all)).toMatchObject({ hidden: false, operatorKinds: [] });
    expect(hidden((id) => id !== 'acme')).toMatchObject({ hidden: true });
    const readOnly = vatWith({ readOnly: true });
    expect(readOnly((id) => id !== 'acme')).toMatchObject({ readOnly: true, operatorKinds: ['label', 'readOnly'] });
    expect(readOnly(all)).toMatchObject({ readOnly: false, operatorKinds: [] });
    expect(readOnly((id) => id !== 'acme')).toMatchObject({ readOnly: true });
  });

  it('applies no alias row, shadowed or not: only the live key’s row (D-300.47)', () => {
    const rows = [row({ formId: 'widget.edit', fieldKey: 'sku', hidden: true }), row({ formId: 'widget.edit', fieldKey: 'code', labels: BOTH })];
    expect(formOf(rows)!.fields.find((f) => f.key === 'code')).toMatchObject({ hidden: false, label: { source: 'operator', text: BOTH }, operatorKinds: ['label'] });
    expect(formOf([rows[0]!])!.fields.find((f) => f.key === 'code')).toMatchObject({ hidden: false, operatorKinds: [] });
  });

  it('never takes a family member or a core key for a slot', () => {
    const form = formOf([row({ formId: 'widget.create', fieldKey: 'attributeValues.color', hidden: true })], all, 'widget.create');
    expect(form).not.toHaveProperty('slots');
  });

  it('is not served for a form whose owner is absent', () => {
    expect(formOf([row({ formId: 'widget.edit', fieldKey: 'acme_erp.code', hidden: true })], (id) => id !== 'widgets')).toBeUndefined();
  });
});

describe('FormRegistry answers the operator layer from its sealed model', () => {
  it('validates, describes, lists and rekeys through the registry, and is empty before the seal', () => {
    const before = new FormRegistry({ permissionChecker: () => undefined });
    expect(before.validateLayout('widget.edit', [field({ key: 'name', labels: BOTH })])).toEqual([{ path: 'formId', code: 'unknown-form' }]);
    expect(before.layoutForms([])).toEqual({ forms: [] });

    const present = new Set(['widgets', 'acme', 'acme_erp']);
    const registry = new FormRegistry({ permissionChecker: () => undefined, isPresent: (id) => present.has(id) });
    const { writers: _writers, formats: _formats, ...input } = sealInput();
    registry.registerFieldSets('widgets', [
      { set: SET, writers: [{ on: { action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] } as never, mode: 'update', writes: ['name', 'code', 'vat'], project: () => ({ after: {}, changed: [] }) }] },
    ]);
    registry.seal({ ...input, hookableActions: [{ moduleId: 'widgets', action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] }] });
    expect(registry.validateLayout('widget.edit', [field({ key: 'name', hidden: true })])).toEqual([{ path: 'fields.0.hidden', code: 'hidden-required-field' }]);
    expect(registry.layoutForm('widget.edit', [])?.id).toBe('widget.edit');
    expect(registry.layoutForms([]).forms.map((form) => form.id)).toEqual(['widget.create', 'widget.edit']);
    expect(registry.layoutRekeys([row({ formId: 'widget.edit', fieldKey: 'sku' })])).toEqual([{ formId: 'widget.edit', from: 'sku', to: 'code' }]);
    present.delete('acme_erp');
    expect(registry.layoutForm('widget.edit', [row({ formId: 'widget.edit', fieldKey: 'acme_erp.code', hidden: true })])!.slots[0]!.status).toBe('owner-absent');
  });
});

describe('the effective-forms memo follows the operator layer’s own cache (SC-008)', () => {
  it('reads the layer on every call and recomputes only when it answers a different array', async () => {
    let rows: FormLayoutOverrideRow[] = [];
    const registry = new FormRegistry({ permissionChecker: () => undefined, operatorLayer: () => ({ listAll: async () => rows }) });
    const { writers: _w, formats: _f, ...input } = sealInput();
    registry.registerFieldSets('widgets', [
      { set: SET, writers: [{ on: { action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] } as never, mode: 'update', writes: ['name', 'code', 'vat'], project: () => ({ after: {}, changed: [] }) }] },
    ]);
    registry.seal({ ...input, hookableActions: [{ moduleId: 'widgets', action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] }] });
    const first = await registry.effectiveForms();
    expect(await registry.effectiveForms()).toBe(first);
    // The layer's cache reloaded: a new array, so a new body, with no announcement and no wait.
    rows = [row({ formId: 'widget.edit', fieldKey: 'note', labels: BOTH })];
    const second = await registry.effectiveForms();
    expect(second).not.toBe(first);
    expect(second.response.forms.find((f) => f.id === 'widget.edit')!.fields.find((f) => f.key === 'note')!.label).toEqual({ source: 'operator', text: BOTH });
    // The same array again: the memo holds.
    expect(await registry.effectiveForms()).toBe(second);
  });
});

describe('family members on the operator layer (T065c, D-300.85, D-300.86)', () => {
  const ITEM = defineFieldSet({
    id: 'item',
    ownerModuleId: 'items',
    fields: [
      { key: 'name', type: 'string', required: false, accepts: ['label', 'position'] },
      { key: 'attributeValues.*', type: 'string', required: false, accepts: ['label', 'help', 'position'] },
      { key: 'optionValues.*', type: 'string', required: false, accepts: ['label', 'help', 'position'] },
    ],
  });
  const ITEM_EDIT = defineAdminForm({
    id: 'item.edit',
    fieldSet: 'item',
    mode: 'edit',
    sections: [
      { key: 'main', keys: ['name'] },
      { key: 'attributes', keys: ['attributeValues.*'] },
      { key: 'options', keys: ['optionValues.*'] },
    ],
  });
  const declarations = (): Omit<FormSealInput, 'writers' | 'formats'> => ({
    fieldSets: [{ moduleId: 'items', set: ITEM }],
    adminForms: [{ moduleId: 'items', form: ITEM_EDIT }],
    formOverrides: [],
    inputControls: [],
    hookableActions: [],
    moduleDependencies: { items: [], acme_erp: ['items'], custom_fields: [] },
    permissionCodes: [],
    origins: { items: 'core', acme_erp: 'deployment', custom_fields: 'core' },
    installedPackageNames: {},
  });
  const items = () => sealForms({ ...declarations(), writers: [], formats: [] });
  const check = (fields: FormLayoutFieldInput[]) => validateOperatorLayout(items(), all, 'item.edit', fields);
  const at = (position: FormLayoutFieldInput['position'], key = 'attributeValues.color') => check([field({ key, position })]);

  describe('validateOperatorLayout', () => {
    it('unknown-section: a member position that names a section', () => {
      expect(at({ section: 'attributes' })).toEqual([{ path: 'fields.0.position', code: 'unknown-section' }]);
      expect(at({ section: 'attributes', after: 'attributeValues.size' })).toEqual([{ path: 'fields.0.position', code: 'unknown-section' }]);
    });

    it('unknown-field: a member anchored on a declared key, on itself or on another family’s member', () => {
      for (const position of [{ after: 'name' }, { before: 'attributeValues.*' }, { after: 'attributeValues.color' }, { before: 'optionValues.red' }]) {
        expect(at(position), JSON.stringify(position)).toEqual([{ path: 'fields.0.position', code: 'unknown-field' }]);
      }
    });

    it('admits a sibling anchor, whether or not the sibling exists (members are data)', () => {
      expect(at({ after: 'attributeValues.size' })).toEqual([]);
      expect(at({ before: 'attributeValues.neverDefined' })).toEqual([]);
    });

    it('a declared key anchored on a member is still unknown-field', () => {
      expect(at({ after: 'attributeValues.color' }, 'name')).toEqual([{ path: 'fields.0.position', code: 'unknown-field' }]);
    });

    it('admits a slot row anchored on a member of a family the form shows', () => {
      expect(at({ after: 'attributeValues.color' }, 'acme_erp.code')).toEqual([]);
      expect(at({ after: 'colourValues.red' }, 'acme_erp.code')).toEqual([{ path: 'fields.0.position', code: 'unknown-field' }]);
    });
  });

  describe('honouredPosition', () => {
    const set = () => items().fieldSets.get('item')!;
    const ITEM_FORM = items().forms[0]!;
    it('honours a member’s sibling anchor, and drops any other member position', () => {
      expect(honouredPosition(set(), ITEM_FORM, row({ formId: 'item.edit', fieldKey: 'attributeValues.color', after: 'attributeValues.size' }))).toEqual({ after: 'attributeValues.size' });
      expect(honouredPosition(set(), ITEM_FORM, row({ formId: 'item.edit', fieldKey: 'attributeValues.color', section: 'attributes' }))).toBeNull();
      expect(honouredPosition(set(), ITEM_FORM, row({ formId: 'item.edit', fieldKey: 'attributeValues.color', after: 'name' }))).toBeNull();
      expect(honouredPosition(set(), ITEM_FORM, row({ formId: 'item.edit', fieldKey: 'attributeValues.color', after: 'optionValues.red' }))).toBeNull();
    });

    it('honours a slot’s member anchor, and still refuses a declared key’s', () => {
      expect(honouredPosition(set(), ITEM_FORM, row({ formId: 'item.edit', fieldKey: 'acme_erp.code', before: 'attributeValues.color' }))).toEqual({ before: 'attributeValues.color' });
      expect(honouredPosition(set(), ITEM_FORM, row({ formId: 'item.edit', fieldKey: 'name', after: 'attributeValues.color' }))).toBeNull();
    });
  });

  describe('layoutForm with the live members', () => {
    const live = new Map([['attributeValues.*', new Set(['attributeValues.color', 'attributeValues.size'])]]);
    const detail = (rows: FormLayoutOverrideRow[], members?: ReadonlyMap<string, ReadonlySet<string>>, isPresent: (id: string) => boolean = all) =>
      operatorLayoutDetail(items(), isPresent, 'item.edit', rows, members)!;
    const entry = (rows: FormLayoutOverrideRow[], key: string, members?: ReadonlyMap<string, ReadonlySet<string>>, isPresent?: (id: string) => boolean) =>
      detail(rows, members, isPresent).fields.find((candidate) => candidate.key === key)!;

    it('a member row whose member is not live is orphaned', () => {
      const rows = [row({ formId: 'item.edit', fieldKey: 'attributeValues.gone', labels: BOTH })];
      expect(FormLayoutDetailSchema.safeParse(detail(rows, live)).success).toBe(true);
      expect(entry(rows, 'attributeValues.gone', live).status).toBe('orphaned');
      expect(entry([row({ formId: 'item.edit', fieldKey: 'attributeValues.color', labels: BOTH })], 'attributeValues.color', live).status).toBe('active');
    });

    it('a member row whose anchor is not live carries position-fallback', () => {
      const rows = [row({ formId: 'item.edit', fieldKey: 'attributeValues.color', after: 'attributeValues.gone' })];
      expect(entry(rows, 'attributeValues.color', live).notices).toEqual(['position-fallback']);
      expect(entry([row({ formId: 'item.edit', fieldKey: 'attributeValues.color', after: 'attributeValues.size' })], 'attributeValues.color', live).notices).toEqual([]);
    });

    it('without live members, or for a family no source answers, the detail is as before', () => {
      const rows = [
        row({ formId: 'item.edit', fieldKey: 'attributeValues.gone', after: 'attributeValues.alsoGone' }),
        row({ formId: 'item.edit', fieldKey: 'optionValues.gone', labels: BOTH }),
      ];
      expect(entry(rows, 'attributeValues.gone')).toMatchObject({ status: 'active', notices: [] });
      expect(entry(rows, 'optionValues.gone', live)).toMatchObject({ status: 'active', notices: [] });
      expect(detail(rows)).toEqual(operatorLayoutDetail(items(), all, 'item.edit', rows));
    });

    it('with the owner absent, a member row is owner-absent whatever the live members say', () => {
      const rows = [row({ formId: 'item.edit', fieldKey: 'attributeValues.gone', labels: BOTH })];
      expect(entry(rows, 'attributeValues.gone', live, (id) => id !== 'items').status).toBe('owner-absent');
    });
  });

  describe('FormRegistry.liveFamilyMembers', () => {
    function registryWith(source: () => Promise<readonly string[]>, isPresent: (id: string) => boolean = all) {
      const warnings: Record<string, unknown>[] = [];
      const registry = new FormRegistry({ permissionChecker: () => undefined, isPresent, log: { warn: (object) => void warnings.push(object) } });
      registry.registerFieldSets('items', [{ set: ITEM, writers: [], familyMembers: { 'attributeValues.*': source } }]);
      registry.seal(declarations());
      return { registry, warnings };
    }

    it('asks the source only when the form has a member row, and once per call', async () => {
      let asked = 0;
      const { registry } = registryWith(() => {
        asked += 1;
        return Promise.resolve(['attributeValues.color', 'attributeValues.size']);
      });
      expect(await registry.liveFamilyMembers('item.edit', [row({ formId: 'item.edit', fieldKey: 'name', labels: BOTH })])).toBeUndefined();
      expect(await registry.liveFamilyMembers('item.edit', [row({ formId: 'item.other', fieldKey: 'attributeValues.color', labels: BOTH })])).toBeUndefined();
      expect(asked).toBe(0);
      const rows = [row({ formId: 'item.edit', fieldKey: 'attributeValues.color', labels: BOTH }), row({ formId: 'item.edit', fieldKey: 'attributeValues.size', helps: BOTH })];
      const members = await registry.liveFamilyMembers('item.edit', rows);
      expect(asked).toBe(1);
      expect(members).toEqual(new Map([['attributeValues.*', new Set(['attributeValues.color', 'attributeValues.size'])]]));
      await registry.liveFamilyMembers('item.edit', rows);
      expect(asked).toBe(2);
      expect(registry.layoutForm('item.edit', [row({ formId: 'item.edit', fieldKey: 'attributeValues.gone', labels: BOTH })], members)!.fields.at(-1)!.status).toBe('orphaned');
    });

    it('answers undefined and logs a warning when the source throws', async () => {
      const { registry, warnings } = registryWith(() => Promise.reject(new Error('down')));
      expect(await registry.liveFamilyMembers('item.edit', [row({ formId: 'item.edit', fieldKey: 'attributeValues.color', labels: BOTH })])).toBeUndefined();
      expect(warnings).toEqual([expect.objectContaining({ formId: 'item.edit', family: 'attributeValues.*' })]);
    });

    it('does not ask the source of a form whose owner is absent', async () => {
      let asked = 0;
      const { registry } = registryWith(() => {
        asked += 1;
        return Promise.resolve([]);
      }, (id) => id !== 'items');
      expect(await registry.liveFamilyMembers('item.edit', [row({ formId: 'item.edit', fieldKey: 'attributeValues.color', labels: BOTH })])).toBeUndefined();
      expect(asked).toBe(0);
    });

    it('answers undefined for an undeclared form, and before the seal', async () => {
      const { registry } = registryWith(() => Promise.resolve([]));
      expect(await registry.liveFamilyMembers('item.unknown', [row({ formId: 'item.unknown', fieldKey: 'attributeValues.color', labels: BOTH })])).toBeUndefined();
      expect(await new FormRegistry({ permissionChecker: () => undefined }).liveFamilyMembers('item.edit', [])).toBeUndefined();
    });
  });
});

describe('host labels on the operator detail (issue #2463)', () => {
  const SET = defineFieldSet({
    id: 'gadget',
    ownerModuleId: 'gadgets',
    fields: [
      { key: 'name', type: 'string', required: false, accepts: ['label'], labelKey: 'fields.name' },
      { key: 'code', type: 'string', required: false, accepts: ['label'], labelKey: 'fields.code' },
      { key: 'note', type: 'string', required: false, accepts: ['label'] },
    ],
  });
  const FORM = defineAdminForm({
    id: 'gadget.edit',
    fieldSet: 'gadget',
    mode: 'edit',
    sections: [
      { key: 'main', keys: ['name', 'code'], labelKey: 'forms.section.main' },
      { key: 'more', keys: ['note'] },
    ],
  });

  it('projects a field labelKey onto core and a section labelKey onto the section, not into code or the effective field', () => {
    const sealed = sealForms({
      fieldSets: [{ moduleId: 'gadgets', set: SET }],
      adminForms: [{ moduleId: 'boards', form: FORM }],
      formOverrides: [override('acme', { target: 'gadget.name', labelKey: 'overrides.name' })],
      inputControls: [],
      hookableActions: [],
      moduleDependencies: { gadgets: [], boards: ['gadgets'], acme: ['gadgets'], custom_fields: [] },
      permissionCodes: [],
      origins: { gadgets: 'core', boards: 'core', acme: 'deployment', custom_fields: 'core' },
      installedPackageNames: {},
      writers: [],
      formats: [],
    });
    const answer = FormLayoutDetailSchema.parse(operatorLayoutDetail(sealed, all, 'gadget.edit', [])!);
    const host = { source: 'code' as const, module: 'gadgets', key: 'fields.name' };
    expect(answer.sections).toEqual([
      { key: 'main', keys: ['name', 'code'], label: { source: 'code', module: 'boards', key: 'forms.section.main' } },
      { key: 'more', keys: ['note'] },
    ]);
    const name = answer.fields.find((field) => field.key === 'name')!;
    expect(name.core).toEqual({ section: 'main', required: false, label: host });
    expect(name.code).toEqual([
      { module: 'acme', origin: 'deployment', kinds: ['label'], values: { label: { source: 'code', module: 'acme', key: 'overrides.name' } } },
    ]);
    const code = answer.fields.find((field) => field.key === 'code')!;
    expect(code.core).toEqual({ section: 'main', required: false, label: { source: 'code', module: 'gadgets', key: 'fields.code' } });
    expect(code.code).toEqual([]);
    expect(answer.fields.find((field) => field.key === 'note')!.core).toEqual({ section: 'more', required: false });

    const effective = computeEffectiveForms(sealed, all, []).forms.find((form) => form.id === 'gadget.edit')!;
    expect(effective.fields.find((field) => field.key === 'name')!.label).toEqual({ source: 'code', module: 'acme', key: 'overrides.name' });
    expect(effective.fields.find((field) => field.key === 'code')!.label).toBeUndefined();
    expect(effective.fields.find((field) => field.key === 'note')!.label).toBeUndefined();
  });
});
