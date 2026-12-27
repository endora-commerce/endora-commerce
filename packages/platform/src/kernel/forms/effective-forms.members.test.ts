import { describe, expect, it } from 'vitest';
import {
  EffectiveFormsResponseSchema,
  defineAdminForm,
  defineFieldSet,
  hookableAction,
  type FieldOverride,
  type FormLayoutOverrideRow,
  type ModuleOrigin,
} from '@endora-commerce/contracts';
import { computeEffectiveForms } from './effective-forms.js';
import { FormRegistry } from './registry.js';
import { sealForms, type FormSealInput } from './seal.js';

/**
 * `specs/193-admin-form-extensions/` T065b (WP-P7a; FR-123, D-300.83 to D-300.86;
 * `contracts/field-overrides.md` §2): a family member that a present code override or an operator
 * row in force sets a kind on is served in `forms[].members`, never in `fields`, and only on a
 * form that shows its family. Its `position` is the layer in force, operator over code, among its
 * siblings only. With no member override the response, and so its `ETag`, is what it was.
 */

const ITEM = defineFieldSet({
  id: 'item',
  ownerModuleId: 'items',
  fields: [
    { key: 'name', type: 'string', required: false, accepts: ['label', 'help', 'position', 'hidden'] },
    { key: 'note', type: 'string', required: false, accepts: ['label', 'help', 'position'] },
    { key: 'attributeValues.*', type: 'string', required: false, accepts: ['label', 'help', 'position'] },
    { key: 'optionValues.*', type: 'string', required: false, accepts: ['label', 'help', 'position'] },
  ],
});
const ITEM_EDIT = defineAdminForm({
  id: 'item.edit',
  fieldSet: 'item',
  mode: 'edit',
  sections: [
    { key: 'main', keys: ['name', 'note'] },
    { key: 'attributes', keys: ['attributeValues.*'] },
    { key: 'options', keys: ['optionValues.*'] },
  ],
});
const ITEM_CREATE = defineAdminForm({
  id: 'item.create',
  fieldSet: 'item',
  mode: 'create',
  sections: [
    { key: 'main', keys: ['name', 'note'] },
    { key: 'attributes', keys: ['attributeValues.*'] },
  ],
});
const ITEM_QUICK = defineAdminForm({ id: 'item.quick', fieldSet: 'item', mode: 'create', sections: [{ key: 'main', keys: ['name', 'note'] }] });

const ORIGINS: Record<string, ModuleOrigin> = { items: 'core', acme: 'deployment', acme_two: 'deployment', acme_erp: 'deployment', custom_fields: 'core' };

const override = (moduleId: string, value: Omit<FieldOverride, 'reason'>) => ({ moduleId, override: { reason: 'Because.', ...value } as FieldOverride });

function sealInput(formOverrides: FormSealInput['formOverrides'] = []): FormSealInput {
  return {
    fieldSets: [{ moduleId: 'items', set: ITEM }],
    adminForms: [
      { moduleId: 'items', form: ITEM_EDIT },
      { moduleId: 'items', form: ITEM_CREATE },
      { moduleId: 'items', form: ITEM_QUICK },
    ],
    formOverrides,
    inputControls: [],
    hookableActions: [],
    moduleDependencies: { items: [], acme: ['items'], acme_two: ['items'], acme_erp: ['items'], custom_fields: [] },
    permissionCodes: [],
    origins: ORIGINS,
    installedPackageNames: {},
    writers: [],
    formats: [],
  };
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
  updatedAt: new Date('2026-12-02T00:00:00Z'),
  ...value,
});

const BOTH = { en: 'Shade', pl: 'Odcień' };
const all = (): boolean => true;

function formsOf(overrides: FormSealInput['formOverrides'], rows: readonly FormLayoutOverrideRow[] = [], isPresent: (id: string) => boolean = all) {
  const response = computeEffectiveForms(sealForms(sealInput(overrides)), isPresent, rows);
  expect(EffectiveFormsResponseSchema.safeParse(response).success).toBe(true);
  return response;
}
const formOf = (id: string, ...args: Parameters<typeof formsOf>) => formsOf(...args).forms.find((form) => form.id === id);
const membersOf = (id: string, ...args: Parameters<typeof formsOf>) => formOf(id, ...args)?.members;

describe('forms[].members (T065b, D-300.83)', () => {
  it('carries a code label and help for a member, on every form that shows its family', () => {
    const overrides = [override('acme', { target: 'item.attributeValues.color', labelKey: 'color.label', helpKey: 'color.help' })];
    for (const id of ['item.edit', 'item.create']) {
      expect(membersOf(id, overrides)).toEqual([
        {
          key: 'attributeValues.color',
          family: 'attributeValues.*',
          label: { source: 'code', module: 'acme', key: 'color.label' },
          help: { source: 'code', module: 'acme', key: 'color.help' },
          overriddenBy: [{ module: 'acme', origin: 'deployment', kinds: ['label', 'help'] }],
          operatorKinds: [],
        },
      ]);
    }
  });

  it('serves the operator’s label and help over the code override’s', () => {
    const members = membersOf(
      'item.edit',
      [override('acme', { target: 'item.attributeValues.color', labelKey: 'color.label', helpKey: 'color.help' })],
      [row({ formId: 'item.edit', fieldKey: 'attributeValues.color', labels: BOTH })],
    );
    expect(members).toEqual([
      expect.objectContaining({
        label: { source: 'operator', text: BOTH },
        help: { source: 'code', module: 'acme', key: 'color.help' },
        operatorKinds: ['label'],
      }),
    ]);
  });

  it('serves an operator row in force with no code override, sorted by key', () => {
    const members = membersOf('item.edit', [], [
      row({ formId: 'item.edit', fieldKey: 'attributeValues.size', helps: BOTH }),
      row({ formId: 'item.edit', fieldKey: 'attributeValues.color', labels: BOTH }),
      row({ formId: 'item.edit', fieldKey: 'optionValues.red', labels: BOTH }),
    ]);
    expect(members?.map((member) => [member.key, member.family])).toEqual([
      ['attributeValues.color', 'attributeValues.*'],
      ['attributeValues.size', 'attributeValues.*'],
      ['optionValues.red', 'optionValues.*'],
    ]);
    expect(members?.[0]).toEqual({ key: 'attributeValues.color', family: 'attributeValues.*', label: { source: 'operator', text: BOTH }, overriddenBy: [], operatorKinds: ['label'] });
  });

  it('serves the operator’s sibling anchor as module custom_fields, else the code override’s with its module (D-300.85)', () => {
    const code = [override('acme', { target: 'item.attributeValues.color', position: { after: 'attributeValues.size' } })];
    expect(membersOf('item.edit', code)?.[0]?.position).toEqual({ module: 'acme', after: 'attributeValues.size' });
    const operator = [row({ formId: 'item.edit', fieldKey: 'attributeValues.color', before: 'attributeValues.weight' })];
    expect(membersOf('item.edit', code, operator)?.[0]?.position).toEqual({ module: 'custom_fields', before: 'attributeValues.weight' });
    expect(membersOf('item.create', code, operator)?.[0]?.position).toEqual({ module: 'acme', after: 'attributeValues.size' });
  });

  it('drops a stored member position naming a section, a declared key, another family’s member or itself; the code override’s applies', () => {
    const code = [override('acme', { target: 'item.attributeValues.color', position: { after: 'attributeValues.size' } })];
    for (const stored of [
      { section: 'attributes' },
      { section: 'attributes', after: 'attributeValues.size' },
      { after: 'name' },
      { before: 'attributeValues.*' },
      { after: 'optionValues.red' },
      { after: 'attributeValues.color' },
    ]) {
      const operator = [row({ formId: 'item.edit', fieldKey: 'attributeValues.color', ...stored })];
      expect(membersOf('item.edit', code, operator)?.[0]?.position, JSON.stringify(stored)).toEqual({ module: 'acme', after: 'attributeValues.size' });
      expect(membersOf('item.edit', [], operator), JSON.stringify(stored)).toEqual([expect.not.objectContaining({ position: expect.anything() })]);
    }
  });

  it('does not serve a member of a family the form does not show', () => {
    const overrides = [override('acme', { target: 'item.optionValues.red', labelKey: 'red.label' })];
    expect(membersOf('item.edit', overrides)?.map((member) => member.key)).toEqual(['optionValues.red']);
    expect(formOf('item.create', overrides)).not.toHaveProperty('members');
    const named = [override('acme', { target: 'item.attributeValues.color', forms: ['item.quick', 'item.edit'], labelKey: 'color.label' })];
    expect(formOf('item.quick', named)).not.toHaveProperty('members');
    expect(formOf('item.create', named)).not.toHaveProperty('members');
    expect(formOf('item.create', [], [row({ formId: 'item.create', fieldKey: 'optionValues.red', labels: BOTH })])).not.toHaveProperty('members');
  });

  it('does not serve an absent declaring module’s override', () => {
    const overrides = [
      override('acme', { target: 'item.attributeValues.color', labelKey: 'color.label' }),
      override('acme_two', { target: 'item.attributeValues.size', labelKey: 'size.label' }),
    ];
    expect(membersOf('item.edit', overrides, [], (id) => id !== 'acme')?.map((member) => member.key)).toEqual(['attributeValues.size']);
    expect(formOf('item.edit', overrides, [], (id) => id !== 'acme' && id !== 'acme_two')).not.toHaveProperty('members');
  });

  it('does not serve a member row holding hidden: it is not in force', () => {
    expect(formOf('item.edit', [], [row({ formId: 'item.edit', fieldKey: 'attributeValues.color', labels: BOTH, hidden: true })])).not.toHaveProperty('members');
    expect(formOf('item.edit', [], [row({ formId: 'item.edit', fieldKey: 'attributeValues.color', readOnly: true })])).not.toHaveProperty('members');
  });

  it('never puts a member key in fields', () => {
    const response = formsOf(
      [override('acme', { target: 'item.attributeValues.color', labelKey: 'color.label', position: { before: 'attributeValues.size' } })],
      [row({ formId: 'item.edit', fieldKey: 'optionValues.red', labels: BOTH })],
    );
    for (const form of response.forms) {
      expect(form.fields.map((field) => field.key)).toEqual(form.id === 'item.edit' ? ['name', 'note', 'attributeValues.*', 'optionValues.*'] : form.id === 'item.create' ? ['name', 'note', 'attributeValues.*'] : ['name', 'note']);
    }
  });
});

/**
 * T113 (WP-P7b, D-300.88): a member's `validation` is the merged conjunction of its present
 * contributions, served on every form that shows its family. The family invites `validation`
 * here, so a writer lists it (`accepts-unenforceable` otherwise).
 */
describe('forms[].members[].validation (T113, D-300.88)', () => {
  const RULED = defineFieldSet({
    id: 'item',
    ownerModuleId: 'items',
    fields: [
      { key: 'name', type: 'string', required: false, accepts: ['label'] },
      { key: 'attributeValues.*', type: 'string', required: false, bounds: { maxLength: 4000 }, accepts: ['label', 'help', 'position', 'validation'] },
    ],
  });
  const EDIT = defineAdminForm({ id: 'item.edit', fieldSet: 'item', mode: 'edit', sections: [{ key: 'main', keys: ['name'] }, { key: 'attributes', keys: ['attributeValues.*'] }] });
  const CREATE = defineAdminForm({ id: 'item.create', fieldSet: 'item', mode: 'create', sections: [{ key: 'main', keys: ['name'] }, { key: 'attributes', keys: ['attributeValues.*'] }] });
  const QUICK = defineAdminForm({ id: 'item.quick', fieldSet: 'item', mode: 'create', sections: [{ key: 'main', keys: ['name'] }] });
  const UPDATE = hookableAction<unknown>('item.update', 'item', ['beforeCommit']);

  function ruledForms(overrides: FormSealInput['formOverrides'], isPresent: (id: string) => boolean = all) {
    const sealed = sealForms({
      ...sealInput(overrides),
      fieldSets: [{ moduleId: 'items', set: RULED }],
      adminForms: [EDIT, CREATE, QUICK].map((form) => ({ moduleId: 'items', form })),
      hookableActions: [{ moduleId: 'items', action: 'item.update', objectType: 'item', phases: ['beforeCommit'] }],
      writers: [{ moduleId: 'items', set: RULED, writers: [{ on: UPDATE, mode: 'update', writes: ['name', 'attributeValues.*'], project: () => ({ after: {}, changed: [] }) }] }],
    });
    const response = computeEffectiveForms(sealed, isPresent, []);
    expect(EffectiveFormsResponseSchema.safeParse(response).success).toBe(true);
    return response;
  }
  const membersOn = (response: ReturnType<typeof ruledForms>, id: string) => response.forms.find((form) => form.id === id)?.members;

  const TIGHTENINGS = [
    override('acme', { target: 'item.attributeValues.color', validation: { maxLength: 40, pattern: '^[a-z ]+$' } }),
    override('acme_two', { target: 'item.attributeValues.color', validation: { maxLength: 20, pattern: '^.{2,}$' } }),
    override('acme_erp', { target: 'item.attributeValues.color', validation: { maxLength: 8 } }),
    override('acme', { target: 'item.attributeValues.size', validation: { options: ['S', 'M', 'L'] } }),
  ];

  it('is the conjunction of the present contributions, on every form that shows the family', () => {
    const response = ruledForms(TIGHTENINGS, (id) => id !== 'acme_erp');
    for (const id of ['item.edit', 'item.create']) {
      expect(membersOn(response, id), id).toEqual([
        {
          key: 'attributeValues.color',
          family: 'attributeValues.*',
          validation: { maxLength: 20, patterns: ['^[a-z ]+$', '^.{2,}$'] },
          overriddenBy: [
            { module: 'acme', origin: 'deployment', kinds: ['validation'] },
            { module: 'acme_two', origin: 'deployment', kinds: ['validation'] },
          ],
          operatorKinds: [],
        },
        {
          key: 'attributeValues.size',
          family: 'attributeValues.*',
          validation: { options: ['S', 'M', 'L'] },
          overriddenBy: [{ module: 'acme', origin: 'deployment', kinds: ['validation'] }],
          operatorKinds: [],
        },
      ]);
    }
    expect(response.forms.find((form) => form.id === 'item.quick')).not.toHaveProperty('members');
  });

  it('follows presence: the absent module’s bound joins when it is present, and one module’s pattern is served singly too', () => {
    const color = (isPresent: (id: string) => boolean) => membersOn(ruledForms(TIGHTENINGS, isPresent), 'item.edit')?.find((member) => member.key === 'attributeValues.color');
    expect(color(all)?.validation).toEqual({ maxLength: 8, patterns: ['^[a-z ]+$', '^.{2,}$'] });
    expect(color((id) => id === 'items' || id === 'acme')?.validation).toEqual({ maxLength: 40, patterns: ['^[a-z ]+$'], pattern: '^[a-z ]+$' });
  });

  it('carries no validation on a member only presentation kinds reach', () => {
    const members = membersOn(ruledForms([override('acme', { target: 'item.attributeValues.color', labelKey: 'color.label' })]), 'item.edit');
    expect(members?.[0]).not.toHaveProperty('validation');
  });
});

describe('no member override: the response and its ETag are what they were (T065b)', () => {
  /** Compositions with no member override, each with code and operator layers on declared keys and a slot row. */
  const FIXTURES: readonly { name: string; overrides: FormSealInput['formOverrides']; rows: FormLayoutOverrideRow[]; etag: string }[] = [
    { name: 'bare', overrides: [], rows: [], etag: '"mde6yPYFBpXgM8GbpK-ilM611CccxjAi8dWuoOdvmcc"' },
    {
      name: 'code overrides on declared keys and the family',
      overrides: [
        override('acme', { target: 'item.name', labelKey: 'name.label', position: { after: 'note' } }),
        override('acme', { target: 'item.attributeValues.*', labelKey: 'attributes.label', helpKey: 'attributes.help' }),
        override('acme_two', { target: 'item.note', forms: ['item.edit'], helpKey: 'note.help' }),
      ],
      rows: [],
      etag: '"AzqUvNFm1JtTxUherNVorEc6-RcafA00DgbbM7uDFOk"',
    },
    {
      name: 'operator rows on declared keys, the family and a slot',
      overrides: [override('acme', { target: 'item.name', labelKey: 'name.label' })],
      rows: [
        row({ formId: 'item.edit', fieldKey: 'name', labels: BOTH, hidden: true }),
        row({ formId: 'item.edit', fieldKey: 'attributeValues.*', before: 'name' }),
        row({ formId: 'item.create', fieldKey: 'acme_erp.code', after: 'name', labels: BOTH }),
      ],
      etag: '"JcFMwm5gRICS8KJ_JRWA8-PjFN4dHNI4Vl3jaGvJhvI"',
    },
  ];

  for (const fixture of FIXTURES) {
    it(fixture.name, async () => {
      const registry = new FormRegistry({ permissionChecker: () => undefined, operatorLayer: () => ({ listAll: () => Promise.resolve(fixture.rows) }) });
      const { writers: _writers, formats: _formats, ...input } = sealInput(fixture.overrides);
      registry.seal(input);
      const { response, etag } = await registry.effectiveForms();
      for (const form of response.forms) expect(form).not.toHaveProperty('members');
      // Recorded against `master` (re-recorded after #2118, 0b8bdbb45, which changed the body): the digest of the body, so the body byte for byte.
      expect(etag).toBe(fixture.etag);
    });
  }
});
