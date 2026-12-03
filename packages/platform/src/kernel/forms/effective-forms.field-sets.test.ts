import { describe, expect, it } from 'vitest';
import {
  EffectiveFormsResponseSchema,
  PRESENTATION_OVERRIDES,
  hookableAction,
  type EffectiveField,
  type FieldOverride,
  type FormLayoutOverrideRow,
  type ModuleOrigin,
} from '@endora-commerce/contracts';
import { computeEffectiveForms } from './effective-forms.js';
import { sealForms } from './seal.js';

/**
 * Issue #2115, D-300.90 (`contracts/field-overrides.md` §2): beside `forms`,
 * the effective forms carry `fieldSets` — per field set whose owner is
 * present, each core key with a server-enforced kind in force, with exactly
 * the values a served form carries for it. The operator layer adds nothing,
 * presentation kinds are never served, and slot keys are never listed.
 */

const OWNER = 'widgets';
const RENDERER = 'widget_board';
const UPDATE = hookableAction<unknown>('widget.update', 'widget', ['beforeCommit']);
const ALL = [...PRESENTATION_OVERRIDES, 'validation', 'requiredWhen', 'writePermission'] as const;

type Entry = { moduleId: string; override: Omit<FieldOverride, 'reason'> };

const OVERRIDES: readonly Entry[] = [
  { moduleId: 'acme', override: { target: 'widget.code', validation: { maxLength: 5 }, requiredWhen: { field: 'name', op: 'isNotEmpty' }, labelKey: 'forms.code', forms: ['widget.edit'] } },
  { moduleId: 'acme_two', override: { target: 'widget.code', writePermission: 'acme:code', readOnly: true, forms: ['widget.edit'] } },
  { moduleId: 'acme_two', override: { target: 'widget.name', validation: { minLength: 2, format: 'email' } } },
  { moduleId: 'acme', override: { target: 'widget.note', labelKey: 'forms.note', hidden: true } },
];

function sealed(overrides: readonly Entry[] = OVERRIDES, { ownerWritePermission = true }: { ownerWritePermission?: boolean } = {}) {
  const origins: Record<string, ModuleOrigin> = { [OWNER]: 'core', [RENDERER]: 'core', acme: 'deployment', acme_two: 'deployment' };
  return sealForms({
    fieldSets: [
      {
        moduleId: OWNER,
        set: {
          id: 'widget',
          ownerModuleId: OWNER,
          fields: [
            { key: 'code', type: 'string', required: false, accepts: [...ALL] },
            { key: 'name', type: 'string', required: false, accepts: [...ALL] },
            { key: 'secret', type: 'string', required: false, ...(ownerWritePermission ? { writePermission: 'widgets:secret' } : {}), accepts: ['label'] },
            { key: 'note', type: 'string', required: false, accepts: [...PRESENTATION_OVERRIDES] },
          ],
        },
      },
    ],
    adminForms: [
      { moduleId: OWNER, form: { id: 'widget.edit', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['note', 'secret', 'name', 'code'] }] } },
      { moduleId: RENDERER, form: { id: 'widget.board', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['code'] }] } },
    ],
    formOverrides: overrides.map(({ moduleId, override }) => ({ moduleId, override: { ...override, reason: 'Because.' } as FieldOverride })),
    inputControls: [],
    hookableActions: [{ moduleId: OWNER, action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] }],
    moduleDependencies: { [OWNER]: [], [RENDERER]: [OWNER], acme: [OWNER], acme_two: [OWNER] },
    permissionCodes: ['widgets:secret', 'acme:code'],
    origins,
    installedPackageNames: {},
    writers: [
      {
        moduleId: OWNER,
        set: { id: 'widget', ownerModuleId: OWNER, fields: [] },
        writers: [{ on: UPDATE, mode: 'update', writes: ['code', 'name', 'secret', 'note'], project: () => ({ after: {}, changed: [] }) }],
      },
    ],
    formats: [],
  });
}

const SERVER = new Set(['validation', 'requiredWhen', 'writePermission']);

/** What a served form's field says of the server kinds — the projection `fieldSets` must equal. */
function serverKindsOf(field: EffectiveField) {
  return {
    key: field.key,
    ...(field.validation === undefined ? {} : { validation: field.validation }),
    ...(field.requiredWhenConditions === undefined ? {} : { requiredWhenConditions: field.requiredWhenConditions }),
    ...(field.requiredWhen === undefined ? {} : { requiredWhen: field.requiredWhen }),
    ...(field.writePermission === undefined ? {} : { writePermission: field.writePermission }),
    overriddenBy: field.overriddenBy
      .map((entry) => ({ ...entry, kinds: entry.kinds.filter((kind) => SERVER.has(kind)) }))
      .filter((entry) => entry.kinds.length > 0),
  };
}

function row(fieldKey: string, values: Partial<FormLayoutOverrideRow> = {}): FormLayoutOverrideRow {
  return {
    id: `row-${fieldKey}`,
    formId: 'widget.edit',
    fieldKey,
    labels: null,
    helps: null,
    placeholders: null,
    section: null,
    before: null,
    after: null,
    hidden: false,
    readOnly: false,
    version: 1,
    updatedAt: new Date(0),
    ...values,
  };
}

describe('effective forms — fieldSets (issue #2115, D-300.90)', () => {
  it('serves each key with a server kind, sorted, and parses against the contract', () => {
    const response = computeEffectiveForms(sealed(), () => true, []);
    expect(EffectiveFormsResponseSchema.safeParse(response).success).toBe(true);
    expect(response.fieldSets?.map((set) => set.id)).toEqual(['widget']);
    expect(response.fieldSets![0]!.fields.map((field) => field.key)).toEqual(['code', 'name', 'secret']);
  });

  it('equals, for every key a served form also shows, that form’s server kinds', () => {
    const response = computeEffectiveForms(sealed(), () => true, []);
    const rules = new Map(response.fieldSets![0]!.fields.map((field) => [field.key, field]));
    let compared = 0;
    for (const form of response.forms) {
      for (const field of form.fields) {
        const projected = serverKindsOf(field);
        const hasServerKind = projected.validation !== undefined || projected.requiredWhenConditions !== undefined || projected.writePermission !== undefined;
        if (!hasServerKind) {
          expect(rules.has(field.key), `${form.id}.${field.key}`).toBe(false);
          continue;
        }
        expect(rules.get(field.key), `${form.id}.${field.key}`).toEqual(projected);
        compared += 1;
      }
    }
    expect(compared).toBe(4);
  });

  it('serves no presentation kind and no operator kinds', () => {
    const response = computeEffectiveForms(sealed(), () => true, []);
    const code = response.fieldSets![0]!.fields.find((field) => field.key === 'code')!;
    expect(Object.keys(code).sort()).toEqual(['key', 'overriddenBy', 'requiredWhen', 'requiredWhenConditions', 'validation', 'writePermission']);
    expect(code.requiredWhenConditions).toEqual([{ field: 'name', op: 'isNotEmpty' }]);
    expect(code.overriddenBy).toEqual([
      { module: 'acme', origin: 'deployment', kinds: ['validation', 'requiredWhen'] },
      { module: 'acme_two', origin: 'deployment', kinds: ['writePermission'] },
    ]);
  });

  it('serves the owner’s writePermission with no overriding module', () => {
    const response = computeEffectiveForms(sealed(), () => true, []);
    expect(response.fieldSets![0]!.fields.find((field) => field.key === 'secret')).toEqual({ key: 'secret', writePermission: 'widgets:secret', overriddenBy: [] });
  });

  it('owner off: no entry, and no fieldSets key at all', () => {
    const response = computeEffectiveForms(sealed(), (moduleId) => moduleId !== OWNER, []);
    expect(response).not.toHaveProperty('fieldSets');
  });

  it('requires only the owner: every rendering module off still serves the entry', () => {
    const response = computeEffectiveForms(sealed(), (moduleId) => moduleId === OWNER || moduleId === 'acme' || moduleId === 'acme_two', []);
    expect(response.forms.map((form) => form.id)).toEqual(['widget.edit']);
    const off = computeEffectiveForms(sealed(), (moduleId) => moduleId !== RENDERER, []);
    expect(off.fieldSets).toEqual(computeEffectiveForms(sealed(), () => true, []).fieldSets);
  });

  it('a declaring module off takes its kinds, and a key left with none, with it', () => {
    const response = computeEffectiveForms(sealed(), (moduleId) => moduleId !== 'acme_two', []);
    const keys = response.fieldSets![0]!.fields.map((field) => field.key);
    expect(keys).toEqual(['code', 'secret']);
    expect(response.fieldSets![0]!.fields[0]).not.toHaveProperty('writePermission');
  });

  it('absent when no field set has a server-enforced kind', () => {
    const presentationOnly: readonly Entry[] = [{ moduleId: 'acme', override: { target: 'widget.note', hidden: true } }];
    expect(computeEffectiveForms(sealed(presentationOnly), () => true, []).fieldSets!.map((set) => set.fields.map((field) => field.key))).toEqual([['secret']]);
    const response = computeEffectiveForms(sealed(presentationOnly, { ownerWritePermission: false }), () => true, []);
    expect(response.forms).toHaveLength(2);
    expect(response).not.toHaveProperty('fieldSets');
  });

  it('operator rows have no effect', () => {
    const rows = [
      row('code', { readOnly: true, labels: { en: 'Code' } }),
      row('name', { hidden: true, before: 'code' }),
      row('note', { readOnly: true }),
      row('acme.extra', { hidden: true }),
    ];
    const bare = computeEffectiveForms(sealed(), () => true, []);
    const layered = computeEffectiveForms(sealed(), () => true, rows);
    expect(layered.forms).not.toEqual(bare.forms);
    expect(layered.fieldSets).toEqual(bare.fieldSets);
  });

  it('never lists a slot key', () => {
    const sealedForms = sealed();
    const response = computeEffectiveForms(sealedForms, () => true, [row('acme.extra', { hidden: true })]);
    const set = sealedForms.fieldSets.get('widget')!;
    for (const field of response.fieldSets![0]!.fields) {
      expect(set.set.fields.map((declared) => declared.key), field.key).toContain(field.key);
    }
  });
});
