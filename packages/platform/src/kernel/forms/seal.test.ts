import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CUSTOMER_ACCOUNT_FIELD_SET,
  CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS,
  PRESENTATION_OVERRIDES,
  defineAdminForm,
  defineFieldSet,
  hookableAction,
  toHookableActionDeclaration,
  type FieldOverride,
  type ModuleOrigin,
} from '@endora-commerce/contracts';
import {
  FormCompositionError,
  InvalidFormOverrideGrantError,
  PackageFormOverrideNotGrantedError,
} from './errors.js';
import type { SlotProjectionDeclaration } from '../../commands/hooks/types.js';
import { FormRegistry } from './registry.js';
import { sealForms, type FormSealInput } from './seal.js';
import type { FieldSetWriter } from './types.js';

/**
 * `specs/193-admin-form-extensions/` T019 (FR-021, FR-051, D-300.2;
 * `contracts/field-overrides.md` §3, `form-field-declaration.md` §3,
 * `field-rules.md` §2, `input-controls.md` §2 – §3): composition refuses each
 * declaration that would promise a rule nobody enforces or a form nobody can
 * fill, naming the module, the field set, the field and the remedy.
 */

const WIDGET = defineFieldSet({
  id: 'widget',
  ownerModuleId: 'widgets',
  fields: [
    {
      key: 'name',
      type: 'string',
      required: true,
      bounds: { minLength: 1, maxLength: 100 },
      accepts: ['label', 'help', 'placeholder', 'position', 'control', 'behaviour', 'validation', 'readOnly'],
    },
    {
      key: 'code',
      type: 'string',
      required: false,
      bounds: { maxLength: 32 },
      accepts: [...PRESENTATION_OVERRIDES, 'validation', 'requiredWhen', 'writePermission'],
      deprecatedAliases: [{ key: 'oldCode', since: '0.112.0' }],
    },
    { key: 'kind', type: 'enum', options: ['a', 'b', 'c'], required: false, accepts: [...PRESENTATION_OVERRIDES, 'validation', 'requiredWhen'] },
    { key: 'size', type: 'decimal', required: false, bounds: { min: 0, max: 1000 }, accepts: [...PRESENTATION_OVERRIDES, 'validation'] },
    { key: 'parentId', type: 'reference', references: 'widget', required: false, accepts: [...PRESENTATION_OVERRIDES] },
    { key: 'count', type: 'integer', required: false, accepts: ['validation'] },
    { key: 'emails', type: 'string[]', required: false, accepts: [...PRESENTATION_OVERRIDES, 'validation', 'requiredWhen', 'writePermission'] },
    { key: 'note', type: 'string', required: false, accepts: ['label'] },
    { key: 'secret', type: 'string', required: false, writePermission: 'widgets:secret', accepts: ['label'] },
    { key: 'attributeValues.*', type: 'string', required: false, accepts: ['label', 'validation'] },
  ],
});

const CREATE = defineAdminForm({
  id: 'widget.create',
  fieldSet: 'widget',
  mode: 'create',
  sections: [
    { key: 'main', keys: ['name', 'code', 'kind', 'size'] },
    { key: 'more', keys: ['parentId', 'emails', 'note', 'secret'] },
  ],
});
const EDIT = defineAdminForm({
  id: 'widget.edit',
  fieldSet: 'widget',
  mode: 'edit',
  sections: [
    { key: 'main', keys: ['name', 'code', 'kind', 'size'] },
    { key: 'extra', keys: ['parentId', 'emails', 'note', 'secret'] },
  ],
});

const WIDGET_CREATE = hookableAction<unknown>('widget.create', 'widget', ['beforeCommit']);
const WIDGET_UPDATE = hookableAction<unknown>('widget.update', 'widget', ['beforeCommit']);
const WIDGET_BULK = hookableAction<unknown>('widget.bulk_update.item', 'widget', ['beforeCommit']);
const ALL_KEYS = ['name', 'code', 'kind', 'size', 'parentId', 'count', 'emails', 'note', 'secret', 'attributeValues.*'];

function writer(on: typeof WIDGET_CREATE, extra: Partial<FieldSetWriter> = {}): FieldSetWriter {
  return {
    on,
    mode: on === WIDGET_CREATE ? 'create' : 'update',
    project: () => ({ after: {}, changed: [] }),
    writes: ALL_KEYS,
    ...extra,
  };
}

const ORIGINS: Record<string, ModuleOrigin> = {
  widgets: 'core',
  other_core: 'core',
  acme: 'deployment',
  acme_two: 'deployment',
  vendor_pim: 'package',
  nodeps: 'deployment',
};

function input(extra: Partial<FormSealInput> = {}): FormSealInput {
  return {
    fieldSets: [{ moduleId: 'widgets', set: WIDGET }],
    adminForms: [
      { moduleId: 'widgets', form: CREATE },
      { moduleId: 'widgets', form: EDIT },
    ],
    formOverrides: [],
    inputControls: [{ moduleId: 'acme', control: { id: 'acme.nip', outputType: 'string', format: 'acme.nip' } }],
    hookableActions: [
      { moduleId: 'widgets', action: 'widget.create', objectType: 'widget', phases: ['beforeCommit'] },
      { moduleId: 'widgets', action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] },
    ],
    moduleDependencies: {
      widgets: [],
      other_core: ['widgets'],
      acme: ['widgets'],
      acme_two: ['widgets'],
      vendor_pim: ['widgets'],
      nodeps: [],
    },
    permissionCodes: ['widgets:secret', 'widgets:code', 'acme:code'],
    formOverrideGrants: {},
    origins: ORIGINS,
    installedPackageNames: { vendor_pim: '@vendor/pim' },
    writers: [{ moduleId: 'widgets', set: WIDGET, writers: [writer(WIDGET_CREATE), writer(WIDGET_UPDATE)] }],
    formats: [{ moduleId: 'acme', id: 'acme.nip', validate: (value) => /^\d{10}$/.test(value) }],
    ...extra,
  };
}

const override = (moduleId: string, value: Omit<FieldOverride, 'reason'> & { reason?: string }) => ({
  moduleId,
  override: { reason: 'Because the deployment says so.', ...value } as FieldOverride,
});

/** The refusal `sealForms` throws for `extra`, or a failure when it does not throw. */
function refusal(extra: Partial<FormSealInput>): FormCompositionError {
  try {
    sealForms(input(extra));
  } catch (error) {
    if (error instanceof FormCompositionError) return error;
    throw error;
  }
  throw new Error('sealForms did not refuse');
}

describe('sealForms — a valid composition (193 T019)', () => {
  it('seals the fixture with no refusal and no warning', () => {
    const sealed = sealForms(input());
    expect(sealed.warnings).toEqual([]);
    expect(sealed.fieldSets.get('widget')?.ownerModuleId).toBe('widgets');
  });

  it('admits a deployment override within accepts, on a granted package too', () => {
    const sealed = sealForms(
      input({
        formOverrides: [
          override('acme', { target: 'widget.code', labelKey: 'widget.code.label', validation: { maxLength: 10, pattern: '^[A-Z]+$' } }),
          override('vendor_pim', { target: 'widget.kind', validation: { options: ['a', 'b'] } }),
        ],
        formOverrideGrants: { widget: [{ moduleId: 'vendor_pim', packageName: '@vendor/pim', reason: 'PIM owns kinds.' }] },
      }),
    );
    expect(sealed.warnings).toEqual([]);
  });

  it('warns, and does not refuse, an override naming a deprecated alias (FR-071)', () => {
    const sealed = sealForms(input({ formOverrides: [override('acme', { target: 'widget.oldCode', labelKey: 'a.b' })] }));
    expect(sealed.warnings).toEqual([expect.objectContaining({ code: 'deprecated-target', moduleId: 'acme', fieldSet: 'widget', field: 'oldCode' })]);
  });
});

describe('sealForms — the owner side (193 T019, form-field-declaration.md §2 – §3, field-rules.md §2)', () => {
  it('duplicate-field-set', () => {
    expect(refusal({ fieldSets: [{ moduleId: 'widgets', set: WIDGET }, { moduleId: 'other_core', set: WIDGET }] }).code).toBe('duplicate-field-set');
  });

  it('duplicate-form', () => {
    expect(refusal({ adminForms: [{ moduleId: 'widgets', form: CREATE }, { moduleId: 'other_core', form: CREATE }] }).code).toBe('duplicate-form');
  });

  it('unknown-field-set: a form over a set nobody declares', () => {
    const form = defineAdminForm({ id: 'gadget.create', fieldSet: 'gadget', mode: 'create', sections: [{ key: 'main', keys: ['name'] }] });
    expect(refusal({ adminForms: [{ moduleId: 'widgets', form }] }).code).toBe('unknown-field-set');
  });

  it('unknown-field: a form showing a key its set does not declare', () => {
    const form = defineAdminForm({ id: 'widget.quick', fieldSet: 'widget', mode: 'create', sections: [{ key: 'main', keys: ['name', 'colour'] }] });
    const error = refusal({ adminForms: [{ moduleId: 'widgets', form }] });
    expect(error).toMatchObject({ code: 'unknown-field', moduleId: 'widgets', fieldSet: 'widget', field: 'colour' });
  });

  it('form-owner-not-a-dependency: a form declared by a module that does not depend on the set owner (FR-083)', () => {
    const form = defineAdminForm({ id: 'widget.quick', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['name'] }] });
    expect(refusal({ adminForms: [{ moduleId: 'nodeps', form }] }).code).toBe('form-owner-not-a-dependency');
  });

  it('unknown-permission: an owner writePermission outside the vocabulary', () => {
    expect(refusal({ permissionCodes: ['widgets:code'] })).toMatchObject({ code: 'unknown-permission', field: 'secret' });
  });

  it('foreign-field-set-registration: writers registered by a module that does not own the set', () => {
    expect(refusal({ writers: [{ moduleId: 'acme', set: WIDGET, writers: [writer(WIDGET_UPDATE)] }] }).code).toBe('foreign-field-set-registration');
  });

  it('unknown-field-set: writers for a set no manifest declares', () => {
    const set = defineFieldSet({ id: 'gadget', ownerModuleId: 'widgets', fields: [{ key: 'name', type: 'string', required: false, accepts: [] }] });
    expect(refusal({ writers: [...input().writers, { moduleId: 'widgets', set, writers: [] }] }).code).toBe('unknown-field-set');
  });

  it('duplicate-field-set-registration: one set registered twice', () => {
    expect(refusal({ writers: [...input().writers, ...input().writers] }).code).toBe('duplicate-field-set-registration');
  });

  it('unknown-field: a writer writing a key outside the set', () => {
    expect(refusal({ writers: [{ moduleId: 'widgets', set: WIDGET, writers: [writer(WIDGET_UPDATE, { writes: ['name', 'colour'] })] }] }))
      .toMatchObject({ code: 'unknown-field', field: 'colour' });
  });

  it('writer-not-hookable: a writer on an action nobody declares hookable', () => {
    expect(refusal({ writers: [{ moduleId: 'widgets', set: WIDGET, writers: [writer(WIDGET_UPDATE), writer(WIDGET_BULK)] }] }).code).toBe(
      'writer-not-hookable',
    );
  });

  it('writer-not-hookable: a writer on an action that offers no beforeCommit', () => {
    expect(
      refusal({
        hookableActions: [
          { moduleId: 'widgets', action: 'widget.create', objectType: 'widget', phases: ['beforeCommit'] },
          { moduleId: 'widgets', action: 'widget.update', objectType: 'widget', phases: ['afterCommit'] },
        ],
      }).code,
    ).toBe('writer-not-hookable');
  });

  it('rule-check-only-writer-hookable: a rule-check-only writer on a hookable action (FR-113)', () => {
    expect(
      refusal({ writers: [{ moduleId: 'widgets', set: WIDGET, writers: [writer(WIDGET_CREATE), writer(WIDGET_UPDATE, { ruleCheckOnly: true })] }] }).code,
    ).toBe('rule-check-only-writer-hookable');
  });

  it('admits a rule-check-only writer on a non-hookable action', () => {
    expect(() =>
      sealForms(
        input({
          writers: [{ moduleId: 'widgets', set: WIDGET, writers: [writer(WIDGET_CREATE), writer(WIDGET_UPDATE), writer(WIDGET_BULK, { ruleCheckOnly: true })] }],
        }),
      ),
    ).not.toThrow();
  });

  describe('writer-owner-not-a-dependency (#2030, field-rules.md §2)', () => {
    // `widgets` depends on `widget_base`; `acme` depends on `widgets`; `nodeps` on nothing.
    const owned = (extra: { hookable?: FormSealInput['hookableActions']; writers: FieldSetWriter[] }): Partial<FormSealInput> => ({
      hookableActions: [...input().hookableActions, ...(extra.hookable ?? [])],
      moduleDependencies: { ...input().moduleDependencies, widgets: ['widget_base'], widget_base: [] },
      writers: [{ moduleId: 'widgets', set: WIDGET, writers: [writer(WIDGET_CREATE), writer(WIDGET_UPDATE), ...extra.writers] }],
    });
    const BASE_UPDATE = hookableAction<unknown>('widget_base.update', 'widget_base', ['beforeCommit']);
    const BASE_REINDEX = hookableAction<unknown>('widget_base.reindex.item', 'widget_base', ['beforeCommit']);
    const GADGET_UPDATE = hookableAction<unknown>('gadget.update', 'gadget', ['beforeCommit']);
    const GADGET_BULK = hookableAction<unknown>('gadget.bulk_update.item', 'gadget', ['beforeCommit']);
    const ACME_SYNC = hookableAction<unknown>('acme_widget.sync', 'widget', ['beforeCommit']);
    const ORDER_PLACE = hookableAction<unknown>('order.place', 'order', ['beforeCommit']);
    const declared = (moduleId: string, action: string) => ({ moduleId, action, objectType: action.split('.')[0]!, phases: ['beforeCommit' as const] });

    it('admits a writer on an action the owner declares', () => {
      expect(() => sealForms(input(owned({ writers: [] })))).not.toThrow();
    });

    it('admits a writer on an action a module the owner depends on declares', () => {
      expect(() => sealForms(input(owned({ hookable: [declared('widget_base', 'widget_base.update')], writers: [writer(BASE_UPDATE)] })))).not.toThrow();
    });

    it('admits a rule-check-only writer on an action in the owner’s own namespace', () => {
      expect(() => sealForms(input(owned({ writers: [writer(WIDGET_BULK, { ruleCheckOnly: true })] })))).not.toThrow();
    });

    it('admits a rule-check-only writer on an action in a dependency’s namespace', () => {
      expect(() =>
        sealForms(input(owned({ hookable: [declared('widget_base', 'widget_base.update')], writers: [writer(BASE_REINDEX, { ruleCheckOnly: true })] }))),
      ).not.toThrow();
    });

    it('refuses a writer on an action of a module the owner does not depend on', () => {
      const error = refusal(owned({ hookable: [declared('nodeps', 'gadget.update')], writers: [writer(GADGET_UPDATE)] }));
      expect(error).toMatchObject({ code: 'writer-owner-not-a-dependency', moduleId: 'widgets', fieldSet: 'widget' });
      expect(error.message).toContain('nodeps');
    });

    it('refuses a writer on an action of a module that depends on the owner, not the reverse', () => {
      expect(refusal(owned({ hookable: [declared('acme', 'acme_widget.sync')], writers: [writer(ACME_SYNC)] })).code).toBe('writer-owner-not-a-dependency');
    });

    it('refuses a rule-check-only writer in the namespace of a module the owner does not depend on', () => {
      expect(
        refusal(owned({ hookable: [declared('nodeps', 'gadget.update')], writers: [writer(GADGET_BULK, { ruleCheckOnly: true })] })).code,
      ).toBe('writer-owner-not-a-dependency');
    });

    it('refuses a rule-check-only writer in a namespace no composed module declares', () => {
      expect(refusal(owned({ writers: [writer(ORDER_PLACE, { ruleCheckOnly: true })] })).code).toBe('writer-owner-not-a-dependency');
    });

    describe('ruleCheckActions: the explicit owner (#2030 ruling on #2086)', () => {
      const GADGET_REINDEX = hookableAction<unknown>('gadget.reindex.item', 'gadget', ['beforeCommit']);
      const listed = (...entries: [string, string][]) => entries.map(([moduleId, action]) => ({ moduleId, action }));

      it('admits a rule-check-only writer on an action a dependency lists, in another module’s namespace', () => {
        expect(() =>
          sealForms(
            input({
              ...owned({ hookable: [declared('nodeps', 'gadget.update')], writers: [writer(GADGET_REINDEX, { ruleCheckOnly: true })] }),
              ruleCheckActions: listed(['widget_base', 'gadget.reindex.item']),
            }),
          ),
        ).not.toThrow();
      });

      it('refuses a rule-check-only writer in the owner’s own namespace when another module lists the action', () => {
        const error = refusal({ ...owned({ writers: [writer(WIDGET_BULK, { ruleCheckOnly: true })] }), ruleCheckActions: listed(['nodeps', 'widget.bulk_update.item']) });
        expect(error).toMatchObject({ code: 'writer-owner-not-a-dependency', moduleId: 'widgets', fieldSet: 'widget' });
        expect(error.message).toContain('nodeps');
      });

      it('keeps the namespace fallback for an action no manifest lists', () => {
        expect(() =>
          sealForms(input({ ...owned({ writers: [writer(WIDGET_BULK, { ruleCheckOnly: true })] }), ruleCheckActions: listed(['nodeps', 'gadget.reindex.item']) })),
        ).not.toThrow();
      });

      it('duplicate-rule-check-action: two modules list one action', () => {
        const error = refusal({ ruleCheckActions: listed(['widgets', 'widget.bulk_update.item'], ['acme', 'widget.bulk_update.item']) });
        expect(error.code).toBe('duplicate-rule-check-action');
        expect(error.message).toMatch(/acme.*widgets|widgets.*acme/);
      });

      it('rule-check-action-hookable: a listed action some module declares hookable', () => {
        expect(refusal({ ruleCheckActions: listed(['acme', 'widget.update']) })).toMatchObject({ code: 'rule-check-action-hookable', moduleId: 'acme' });
      });
    });

    it('shared-action-namespace: two modules declare hookable actions in one namespace', () => {
      const error = refusal({ hookableActions: [...input().hookableActions, declared('acme', 'widget.sync')] });
      expect(error.code).toBe('shared-action-namespace');
      expect(error.message).toMatch(/'widget'/);
    });
  });

  it('accepts-unenforceable: a field accepting a server-enforced kind no writer writes', () => {
    const writes = ALL_KEYS.filter((key) => key !== 'emails');
    expect(
      refusal({ writers: [{ moduleId: 'widgets', set: WIDGET, writers: [writer(WIDGET_CREATE, { writes }), writer(WIDGET_UPDATE, { writes })] }] }),
    ).toMatchObject({ code: 'accepts-unenforceable', field: 'emails' });
  });

  it('accepts-unenforceable: a field set whose owner registered no writers', () => {
    expect(refusal({ writers: [] }).code).toBe('accepts-unenforceable');
  });
});

describe('sealForms — overrides (193 T019, field-overrides.md §3)', () => {
  const refuse = (...overrides: ReturnType<typeof override>[]) => refusal({ formOverrides: overrides });

  it('unknown-field: a target the set does not declare', () => {
    expect(refuse(override('acme', { target: 'widget.colour', labelKey: 'a.b' }))).toMatchObject({ code: 'unknown-field', moduleId: 'acme', field: 'colour' });
  });

  it('unknown-field-set: a target on a set nobody declares', () => {
    expect(refuse(override('acme', { target: 'gadget.name', labelKey: 'a.b' })).code).toBe('unknown-field-set');
  });

  it('unknown-form: a forms narrowing naming no form of the set', () => {
    expect(refuse(override('acme', { target: 'widget.code', forms: ['widget.quick'], labelKey: 'a.b' })).code).toBe('unknown-form');
  });

  it('unknown-section: a position into a section the form does not have', () => {
    expect(refuse(override('acme', { target: 'widget.code', forms: ['widget.create'], position: { section: 'extra' } })).code).toBe('unknown-section');
  });

  it('unknown-field: a position before a key the form does not show', () => {
    expect(refuse(override('acme', { target: 'widget.code', position: { before: 'colour' } }))).toMatchObject({ code: 'unknown-field', field: 'colour' });
  });

  it('override-not-accepted', () => {
    expect(refuse(override('acme', { target: 'widget.note', hidden: true })).code).toBe('override-not-accepted');
  });

  it('hidden-required-field', () => {
    // `accepts-hidden-on-required` refuses the declaration itself; a hand-built
    // declaration that slipped past it is still refused here.
    const unsafe = { ...WIDGET, fields: WIDGET.fields.map((f) => (f.key === 'name' ? { ...f, accepts: [...f.accepts, 'hidden' as const] } : f)) };
    expect(
      refusal({
        fieldSets: [{ moduleId: 'widgets', set: unsafe }],
        writers: [{ moduleId: 'widgets', set: unsafe, writers: [writer(WIDGET_CREATE), writer(WIDGET_UPDATE)] }],
        formOverrides: [override('acme', { target: 'widget.name', hidden: true })],
      }).code,
    ).toBe('hidden-required-field');
  });

  it('default-on-hidden', () => {
    expect(refuse(override('acme', { target: 'widget.code', hidden: true, default: 'X' })).code).toBe('default-on-hidden');
  });

  it('default-type-mismatch: a default the field type cannot hold', () => {
    expect(refuse(override('acme', { target: 'widget.size', default: 'many' })).code).toBe('default-type-mismatch');
    expect(refuse(override('acme', { target: 'widget.kind', default: 'z' })).code).toBe('default-type-mismatch');
  });

  it('leaves read-only on a required create field to check:admin-forms (D-300.12)', () => {
    // Whether a derivation fills it is the admin layer's to see; composition
    // refuses only what is never submitted.
    expect(() => sealForms(input({ formOverrides: [override('acme', { target: 'widget.name', readOnly: true })] }))).not.toThrow();
  });

  it('required-not-fillable: a tightened-required field hidden on a create form', () => {
    expect(refuse(override('acme', { target: 'widget.code', forms: ['widget.create'], hidden: true }), override('acme_two', { target: 'widget.code', validation: { required: true } })).code).toBe(
      'required-not-fillable',
    );
  });

  it('admits read-only on a required field on an edit form only', () => {
    expect(() => sealForms(input({ formOverrides: [override('acme', { target: 'widget.name', forms: ['widget.edit'], readOnly: true })] }))).not.toThrow();
  });

  it('override-loosens-rule: a bound outside the core bounds', () => {
    expect(refuse(override('acme', { target: 'widget.code', validation: { maxLength: 64 } })).code).toBe('override-loosens-rule');
    expect(refuse(override('acme', { target: 'widget.size', validation: { min: -1 } })).code).toBe('override-loosens-rule');
  });

  it('override-loosens-rule: options outside the core enum', () => {
    expect(refuse(override('acme', { target: 'widget.kind', validation: { options: ['a', 'z'] } })).code).toBe('override-loosens-rule');
  });

  it('override-loosens-rule: a rule the field type does not have', () => {
    expect(refuse(override('acme', { target: 'widget.size', validation: { pattern: '^1' } })).code).toBe('override-loosens-rule');
    expect(refuse(override('acme', { target: 'widget.code', validation: { min: 1 } })).code).toBe('override-loosens-rule');
  });

  it('override-loosens-rule: required on a core-required field', () => {
    expect(refuse(override('acme', { target: 'widget.name', validation: { required: true } })).code).toBe('override-loosens-rule');
  });

  it('override-contradiction: two modules’ bounds with no value between them', () => {
    expect(
      refuse(override('acme', { target: 'widget.code', validation: { minLength: 10 } }), override('acme_two', { target: 'widget.code', validation: { maxLength: 5 } })).code,
    ).toBe('override-contradiction');
  });

  it('override-contradiction: disjoint options', () => {
    expect(
      refuse(override('acme', { target: 'widget.kind', validation: { options: ['a'] } }), override('acme_two', { target: 'widget.kind', validation: { options: ['b'] } })).code,
    ).toBe('override-contradiction');
  });

  it('admits two modules’ formats on one field: both hold, by conjunction (#2030, field-rules.md §1)', () => {
    const sealed = sealForms(
      input({
        formOverrides: [
          override('acme', { target: 'widget.code', validation: { format: 'email' } }),
          override('acme_two', { target: 'widget.code', validation: { format: 'acme.nip' } }),
        ],
      }),
    );
    expect(sealed.warnings).toEqual([]);
  });

  it('control-format-conflict: a validation.format other than the control\u2019s own (FR-033)', () => {
    expect(refuse(override('acme', { target: 'widget.code', control: 'platform.email', validation: { format: 'tel' } })).code).toBe('control-format-conflict');
    expect(() => sealForms(input({ formOverrides: [override('acme', { target: 'widget.code', control: 'platform.email', validation: { format: 'email' } })] }))).not.toThrow();
  });

  it('override-contradiction: options none of which fits the length bounds', () => {
    expect(refuse(override('acme', { target: 'widget.code', validation: { options: ['ABCDE', 'FGHIJ'], maxLength: 3 } })).code).toBe('override-contradiction');
    expect(() => sealForms(input({ formOverrides: [override('acme', { target: 'widget.code', validation: { options: ['AB', 'FGHIJ'], maxLength: 3 } })] }))).not.toThrow();
  });

  it('override-contradiction: no whole number between min and max on an integer field, or under platform.integer', () => {
    expect(refuse(override('acme', { target: 'widget.count', validation: { min: 1.2, max: 1.8 } })).code).toBe('override-contradiction');
    expect(refuse(override('acme', { target: 'widget.size', control: 'platform.integer', validation: { min: 1.2, max: 1.8 } })).code).toBe('override-contradiction');
    expect(() => sealForms(input({ formOverrides: [override('acme', { target: 'widget.size', validation: { min: 1.2, max: 1.8 } })] }))).not.toThrow();
  });

  it('orders forms by id whatever the manifests\u2019 order, so the response and its ETag do not follow it', () => {
    const sealed = sealForms(input({ adminForms: [{ moduleId: 'widgets', form: EDIT }, { moduleId: 'widgets', form: CREATE }] }));
    expect(sealed.forms.map((form) => form.id)).toEqual(['widget.create', 'widget.edit']);
  });

  it('override-conflict: two modules set one presentation kind on one form', () => {
    expect(
      refuse(override('acme', { target: 'widget.code', labelKey: 'a.b' }), override('acme_two', { target: 'widget.code', forms: ['widget.edit'], labelKey: 'c.d' })).code,
    ).toBe('override-conflict');
  });

  it('admits two modules relabelling one field on different forms, and hiding one field together', () => {
    expect(() =>
      sealForms(
        input({
          formOverrides: [
            override('acme', { target: 'widget.code', forms: ['widget.create'], labelKey: 'a.b', hidden: true }),
            override('acme_two', { target: 'widget.code', forms: ['widget.edit'], labelKey: 'c.d' }),
            override('acme_two', { target: 'widget.note', labelKey: 'c.e' }),
            override('acme', { target: 'widget.emails', hidden: true }),
            override('acme_two', { target: 'widget.emails', hidden: true }),
          ],
        }),
      ),
    ).not.toThrow();
  });

  it('override-conflict: two different writePermissions on one field', () => {
    expect(refuse(override('acme', { target: 'widget.code', writePermission: 'widgets:code' }), override('acme_two', { target: 'widget.code', writePermission: 'acme:code' })).code).toBe(
      'override-conflict',
    );
  });

  it('admits two modules\u2019 requiredWhen that only fit the condition caps apart (#2129, D-300.94)', () => {
    const deep = { not: { all: [{ any: [{ field: 'kind', op: 'isEmpty' as const }] }] } };
    expect(() => sealForms(input({ formOverrides: [override('acme', { target: 'widget.code', requiredWhen: deep }), override('acme_two', { target: 'widget.code', requiredWhen: deep })] }))).not.toThrow();
    expect(() =>
      sealForms(
        input({
          formOverrides: [
            override('acme', { target: 'widget.code', requiredWhen: { field: 'kind', op: 'equals', value: 'a' } }),
            override('acme_two', { target: 'widget.code', requiredWhen: { field: 'kind', op: 'equals', value: 'b' } }),
          ],
        }),
      ),
    ).not.toThrow();
  });

  it('unknown-control', () => {
    expect(refuse(override('acme', { target: 'widget.code', control: 'acme.colourWheel' })).code).toBe('unknown-control');
  });

  it('control-type-mismatch: a number control on a string field, and any control on a reference', () => {
    expect(refuse(override('acme', { target: 'widget.code', control: 'platform.number' })).code).toBe('control-type-mismatch');
    expect(refuse(override('acme', { target: 'widget.parentId', control: 'platform.text' })).code).toBe('control-type-mismatch');
  });

  it('control-type-mismatch: a select control on a string field without validation options', () => {
    expect(refuse(override('acme', { target: 'widget.code', control: 'platform.select' })).code).toBe('control-type-mismatch');
    expect(() => sealForms(input({ formOverrides: [override('acme', { target: 'widget.code', control: 'platform.select', validation: { options: ['A', 'B'] } })] }))).not.toThrow();
  });

  it('admits the fit table’s compatible pairs', () => {
    expect(() =>
      sealForms(
        input({
          formOverrides: [
            override('acme', { target: 'widget.code', control: 'acme.nip' }),
            override('acme', { target: 'widget.size', control: 'platform.integer' }),
            override('acme', { target: 'widget.kind', control: 'platform.select' }),
          ],
        }),
      ),
    ).not.toThrow();
  });

  it('format-without-validator: a module control whose format nobody registered', () => {
    expect(refusal({ formats: [], formOverrides: [override('acme', { target: 'widget.code', control: 'acme.nip' })] }).code).toBe('format-without-validator');
  });

  it('format-without-validator: a validation format that is neither a platform format nor registered', () => {
    expect(refuse(override('acme', { target: 'widget.code', validation: { format: 'acme.regon' } })).code).toBe('format-without-validator');
  });

  it('condition-foreign-field: a condition naming another field set’s key or another module’s slot', () => {
    expect(refuse(override('acme', { target: 'widget.code', requiredWhen: { field: 'colour', op: 'isEmpty' } })).code).toBe('condition-foreign-field');
    expect(refuse(override('acme', { target: 'widget.code', visibleWhen: { field: 'other_mod.flag', op: 'isEmpty' } })).code).toBe('condition-foreign-field');
  });

  it('admits a condition on a core key and on the declaring module’s own slot', () => {
    expect(() =>
      sealForms(
        input({
          formOverrides: [
            override('acme', { target: 'widget.code', requiredWhen: { field: 'kind', op: 'equals', value: 'a' } }),
            override('acme', { target: 'widget.emails', visibleWhen: { field: 'acme.flag', op: 'isNotEmpty' } }),
          ],
        }),
      ),
    ).not.toThrow();
  });

  it('unknown-permission: an override writePermission outside the vocabulary', () => {
    expect(refuse(override('acme', { target: 'widget.code', writePermission: 'acme:nothing' })).code).toBe('unknown-permission');
  });

  it('foreign-override: a core module overriding another module’s field set (D-300.2)', () => {
    expect(refuse(override('other_core', { target: 'widget.code', labelKey: 'a.b' })).code).toBe('foreign-override');
  });

  it('override-owner-not-a-dependency', () => {
    expect(refuse(override('nodeps', { target: 'widget.code', labelKey: 'a.b' })).code).toBe('override-owner-not-a-dependency');
  });

  it('PackageFormOverrideNotGrantedError: a package overriding without a grant (D-300.2)', () => {
    const error = refuse(override('vendor_pim', { target: 'widget.code', labelKey: 'a.b' }));
    expect(error).toBeInstanceOf(PackageFormOverrideNotGrantedError);
    expect(error).toMatchObject({ moduleId: 'vendor_pim', fieldSet: 'widget' });
    expect(error.message).toContain('formOverrideGrants');
  });

  it('a family member target is validated against its family (FR-123)', () => {
    expect(() => sealForms(input({ formOverrides: [override('acme', { target: 'widget.attributeValues.color', labelKey: 'a.b' })] }))).not.toThrow();
    expect(refuse(override('acme', { target: 'widget.attributeValues.color', hidden: true })).code).toBe('override-not-accepted');
  });

  it('override-not-accepted: validation on the family’s own key, with the member remedy, though the family accepts validation (193 T113, D-300.89)', () => {
    const error = refuse(override('acme', { target: 'widget.attributeValues.*', validation: { maxLength: 40 } }));
    expect(error).toMatchObject({ code: 'override-not-accepted', moduleId: 'acme', fieldSet: 'widget', field: 'attributeValues.*' });
    expect(error.remedy).toContain('attributeValues.<code>');
    // The same tightening on a member is accepted, and so is the family's own label.
    expect(() => sealForms(input({ formOverrides: [override('acme', { target: 'widget.attributeValues.color', validation: { maxLength: 40, pattern: '^[a-z ]+$' } })] }))).not.toThrow();
    expect(() => sealForms(input({ formOverrides: [override('acme', { target: 'widget.attributeValues.*', labelKey: 'a.b' })] }))).not.toThrow();
  });

  it('override-not-accepted: required on a family member, with the owner remedy; length and pattern stay accepted (D-300.92)', () => {
    for (const validation of [{ required: true }, { required: true, maxLength: 13 }] as const) {
      const error = refuse(override('acme', { target: 'widget.attributeValues.isbn', validation }));
      expect(error).toMatchObject({ code: 'override-not-accepted', moduleId: 'acme', fieldSet: 'widget', field: 'attributeValues.isbn' });
      expect(error.remedy).toContain('make the member required where its owner keeps that, for an attribute its Required setting on the attribute set');
    }
    expect(() => sealForms(input({ formOverrides: [override('acme', { target: 'widget.attributeValues.isbn', validation: { pattern: '^[0-9]{13}$' } })] }))).not.toThrow();
  });
});

describe('sealForms — grants (193 T019, field-overrides.md §4, 189 module-origin.md §5)', () => {
  const granted = (grant: { moduleId: string; packageName: string; reason?: string }, set = 'widget') => ({
    formOverrideGrants: { [set]: [{ reason: 'Because.', ...grant }] },
  });
  const packageOverride = [override('vendor_pim', { target: 'widget.code', labelKey: 'a.b' })];

  const grantRefusal = (extra: Partial<FormSealInput>): InvalidFormOverrideGrantError => {
    const error = refusal(extra);
    expect(error).toBeInstanceOf(InvalidFormOverrideGrantError);
    return error as InvalidFormOverrideGrantError;
  };

  it('unknown-field-set', () => {
    expect(grantRefusal({ formOverrides: packageOverride, ...granted({ moduleId: 'vendor_pim', packageName: '@vendor/pim' }, 'gadget') }).issue).toBe('unknown-field-set');
  });

  it('unknown-module', () => {
    expect(grantRefusal({ ...granted({ moduleId: 'nobody', packageName: '@x/y' }) }).issue).toBe('unknown-module');
  });

  it('not-a-package: a grant naming a deployment or core module', () => {
    expect(grantRefusal({ ...granted({ moduleId: 'acme', packageName: '@x/y' }) }).issue).toBe('not-a-package');
  });

  it('package-name-mismatch: matched on module id and installed package name', () => {
    expect(grantRefusal({ formOverrides: packageOverride, ...granted({ moduleId: 'vendor_pim', packageName: '@impostor/pim' }) }).issue).toBe(
      'package-name-mismatch',
    );
  });

  it('admits a grant no override of that package uses (owner ruling 2026-12-01: `check:admin-forms` refuses it, #2098)', () => {
    // The grant may be used by a `fieldBehaviours` entry, which only the admin
    // half reads; the boot cannot tell a stale grant from a behaviour's.
    const sealed = sealForms(input(granted({ moduleId: 'vendor_pim', packageName: '@vendor/pim' })));
    expect(sealed.fieldSets.get('widget')?.behaviourModules).toEqual(['acme', 'acme_two', 'nodeps', 'vendor_pim']);
  });
});

describe('sealForms — behaviour modules (R-13, field-rules.md §4, #2098)', () => {
  it('admits every deployment module and no core module or ungranted package, the owner excluded', () => {
    expect(sealForms(input()).fieldSets.get('widget')?.behaviourModules).toEqual(['acme', 'acme_two', 'nodeps']);
  });

  it('admits a package granted the field set, and only on that set', () => {
    const sealed = sealForms(
      input({
        formOverrides: [override('vendor_pim', { target: 'widget.kind', labelKey: 'a.b' })],
        formOverrideGrants: { widget: [{ moduleId: 'vendor_pim', packageName: '@vendor/pim', reason: 'PIM owns kinds.' }] },
      }),
    );
    expect(sealed.fieldSets.get('widget')?.behaviourModules).toEqual(['acme', 'acme_two', 'nodeps', 'vendor_pim']);
  });

  it('never lists the owner, whatever its origin', () => {
    const sealed = sealForms(input({ origins: { ...ORIGINS, widgets: 'deployment' } }));
    expect(sealed.fieldSets.get('widget')?.behaviourModules).not.toContain('widgets');
  });
});

describe('sealForms — formats (193 T019, T023, input-controls.md §1)', () => {
  it('refuses a module format registered outside its own namespace', () => {
    expect(refusal({ formats: [{ moduleId: 'acme', id: 'other.nip', validate: () => true }] }).code).toBe('foreign-field-format');
  });

  it('refuses one format registered twice', () => {
    const format = { moduleId: 'acme', id: 'acme.nip', validate: () => true };
    expect(refusal({ formats: [format, format] }).code).toBe('duplicate-field-format');
  });

  it('names module, field set, field and remedy in every refusal', () => {
    const error = refusal({ formOverrides: [override('acme', { target: 'widget.note', hidden: true })] });
    expect(error.message).toContain("'acme'");
    expect(error.message).toContain("'widget'");
    expect(error.message).toContain("'note'");
    expect(error.remedy.length).toBeGreaterThan(10);
  });
});

describe('sealForms — system values (193 D-300.31)', () => {
  /** `kind` is written `c` by a system path the owner declares; `code` is emptied by one. */
  function withSystemValues(): FormSealInput {
    const set = defineFieldSet({
      id: 'widget',
      ownerModuleId: 'widgets',
      fields: WIDGET.fields.map((field) =>
        field.key === 'kind' ? { ...field, systemValues: ['c'] } : field.key === 'code' ? { ...field, systemValues: [null] } : field,
      ),
    });
    return input({ fieldSets: [{ moduleId: 'widgets', set }], writers: [{ moduleId: 'widgets', set, writers: [writer(WIDGET_CREATE), writer(WIDGET_UPDATE)] }] });
  }
  const sealWith = (...overrides: ReturnType<typeof override>[]) => sealForms({ ...withSystemValues(), formOverrides: overrides });

  it('rule-excludes-system-value: a tightening that rejects a value a system path writes', () => {
    let error: unknown;
    try {
      sealWith(override('acme', { target: 'widget.kind', validation: { options: ['a', 'b'] } }));
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(FormCompositionError);
    expect((error as FormCompositionError).code).toBe('rule-excludes-system-value');
    expect((error as Error).message).toMatch(/acme/u);
    expect((error as Error).message).toMatch(/kind/u);
    expect((error as Error).message).toMatch(/"c"/u);
  });

  it('rule-excludes-system-value: a tightened required on a field a system path leaves empty', () => {
    expect(() => sealWith(override('acme', { target: 'widget.code', validation: { required: true } }))).toThrow(/rule-excludes-system-value/u);
  });

  it('admits a tightening every system value keeps', () => {
    expect(() => sealWith(override('acme', { target: 'widget.kind', validation: { options: ['a', 'c'] } }), override('acme', { target: 'widget.code', validation: { maxLength: 8 } }))).not.toThrow();
  });
});

describe('sealForms — erasures (193 T128, D-300.54; constitution 4.7.0 XV)', () => {
  /** A Command the owner declares as erasing personal data: never a writer, so no rule binds it. */
  const WIDGET_ERASED = { action: 'widget.anonymized', objectType: 'widget' } as const;
  const withErasures = (
    erasures: readonly { readonly action: string; readonly objectType: string }[],
    moduleId = 'widgets',
    writes = ALL_KEYS,
  ): Partial<FormSealInput> => ({
    writers: [{ moduleId, set: WIDGET, writers: [writer(WIDGET_CREATE, { writes }), writer(WIDGET_UPDATE, { writes })], erasures }],
  });

  it('admits an erasure beside a server-enforced kind, and never makes it a writer', () => {
    const sealed = sealForms(
      input({
        ...withErasures([WIDGET_ERASED]),
        formOverrides: [
          override('acme', { target: 'widget.emails', validation: { maxLength: 3 }, writePermission: 'acme:code' }),
          override('acme', { target: 'widget.code', requiredWhen: { field: 'kind', op: 'equals', value: 'a' } }),
        ],
      }),
    );
    expect(sealed.warnings).toEqual([]);
    expect(sealed.fieldSets.get('widget')?.rules.get('emails')).toBeDefined();
    expect(sealed.writersByAction.has('widget.anonymized')).toBe(false);
    expect([...sealed.writersByAction.keys()].sort()).toEqual(['widget.create', 'widget.update']);
  });

  it('collects the validated erasure actions into the sealed model, and nothing else (189 D-296.11, #2161)', () => {
    expect([...sealForms(input(withErasures([WIDGET_ERASED]))).erasureActions]).toEqual(['widget.anonymized']);
    expect(sealForms(input(withErasures([]))).erasureActions.size).toBe(0);
    expect(sealForms(input()).erasureActions.size).toBe(0);
  });

  it('collects each validated erasure with the module that declared it, for the erasure-grant seal (189 D-296.12, #2171)', () => {
    expect(sealForms(input(withErasures([WIDGET_ERASED]))).erasures).toEqual([{ action: 'widget.anonymized', moduleId: 'widgets' }]);
    expect(sealForms(input(withErasures([]))).erasures).toEqual([]);
  });

  it('erasure-is-writer: an action declared an erasure and registered as a writer of the same set', () => {
    expect(refusal(withErasures([WIDGET_ERASED, WIDGET_UPDATE]))).toMatchObject({ code: 'erasure-is-writer', moduleId: 'widgets', fieldSet: 'widget' });
    expect(refusal(withErasures([WIDGET_UPDATE])).message).toMatch(/widget\.update/u);
  });

  it('is the owner’s alone: another module’s registration carrying an erasure is refused', () => {
    expect(refusal(withErasures([WIDGET_ERASED], 'acme')).code).toBe('foreign-field-set-registration');
  });

  it('does not count as a writer: a field only an erasure writes is still unenforceable', () => {
    expect(refusal(withErasures([WIDGET_ERASED], 'widgets', ALL_KEYS.filter((key) => key !== 'emails')))).toMatchObject({
      code: 'accepts-unenforceable',
      field: 'emails',
    });
  });

  // Issue #2105 item 1 — the declaration is held to the owner and to the record its writers write.
  describe('erasure-owner-mismatch: the erasure is an action of the field set’s owner', () => {
    it('refuses an action in a namespace no module owns (a typo of the namespace)', () => {
      const error = refusal(withErasures([{ action: 'widgt.anonymized', objectType: 'widget' }]));
      expect(error).toMatchObject({ code: 'erasure-owner-mismatch', moduleId: 'widgets', fieldSet: 'widget' });
      expect(error.message).toMatch(/widgt\.anonymized/u);
    });

    it('refuses a hookable action another module declares, naming that module', () => {
      const error = refusal({
        ...withErasures([{ action: 'gadget.update', objectType: 'widget' }]),
        hookableActions: [
          ...input().hookableActions,
          { moduleId: 'other_core', action: 'gadget.update', objectType: 'widget', phases: ['beforeCommit'] },
        ],
      });
      expect(error).toMatchObject({ code: 'erasure-owner-mismatch', moduleId: 'widgets', fieldSet: 'widget' });
      expect(error.message).toMatch(/'other_core'/u);
    });

    it('refuses an action another module lists in ruleCheckActions, even in the owner’s namespace', () => {
      const error = refusal({
        ...withErasures([{ action: 'widget.purge', objectType: 'widget' }]),
        ruleCheckActions: [{ moduleId: 'other_core', action: 'widget.purge' }],
      });
      expect(error).toMatchObject({ code: 'erasure-owner-mismatch', moduleId: 'widgets' });
      expect(error.message).toMatch(/'other_core'/u);
    });
  });

  describe('erasure-object-type-mismatch: the erasure writes the record the set’s writers write', () => {
    it('refuses an objectType other than the writers’', () => {
      const error = refusal(withErasures([{ action: 'widget.anonymized', objectType: 'widgets' }]));
      expect(error).toMatchObject({ code: 'erasure-object-type-mismatch', moduleId: 'widgets', fieldSet: 'widget' });
      expect(error.message).toMatch(/'widgets'/u);
      expect(error.message).toMatch(/'widget'/u);
    });

    it('is strict when the writers disagree: no objectType is every writer’s', () => {
      const IMPORT = hookableAction<unknown>('widget.import', 'widget_row', ['beforeCommit']);
      expect(
        refusal({
          writers: [
            {
              moduleId: 'widgets',
              set: WIDGET,
              writers: [writer(WIDGET_CREATE), writer(WIDGET_UPDATE), writer(IMPORT, { ruleCheckOnly: true, mode: 'update' })],
              erasures: [WIDGET_ERASED],
            },
          ],
        }).code,
      ).toBe('erasure-object-type-mismatch');
    });

    it('is strict when the set has no writer: there is no record to match', () => {
      expect(refusal({ writers: [{ moduleId: 'widgets', set: WIDGET, writers: [], erasures: [WIDGET_ERASED] }] }).code).toBe(
        'erasure-object-type-mismatch',
      );
    });
  });

  it('admits the shape customer_accounts declares: an unlisted, non-hookable action in the owner’s namespace', () => {
    const owner = 'customer_accounts';
    const profile = ['email', 'firstName', 'lastName'];
    const ruleCheckOnly = (action: string): FieldSetWriter => ({
      on: hookableAction<unknown>(action, 'customer_account', ['beforeCommit']),
      ruleCheckOnly: true,
      mode: 'create',
      project: () => ({ after: {}, changed: [] }),
      writes: profile,
    });
    const hookable = (ref: (typeof CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS)[keyof typeof CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS], mode: 'create' | 'update'): FieldSetWriter => ({
      on: ref,
      mode,
      project: () => ({ after: {}, changed: [] }),
      writes: profile,
    });
    const sealed = sealForms(
      input({
        fieldSets: [{ moduleId: owner, set: CUSTOMER_ACCOUNT_FIELD_SET }],
        adminForms: [],
        hookableActions: Object.values(CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS).map((ref) => ({ moduleId: owner, ...toHookableActionDeclaration(ref) })),
        ruleCheckActions: [
          { moduleId: owner, action: 'customer_account.register_standalone' },
          { moduleId: owner, action: 'customer_account.register_social' },
        ],
        moduleDependencies: { [owner]: [] },
        writers: [
          {
            moduleId: owner,
            set: CUSTOMER_ACCOUNT_FIELD_SET,
            writers: [
              hookable(CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS.create, 'create'),
              hookable(CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS.updateProfile, 'update'),
              ruleCheckOnly('customer_account.register_standalone'),
              ruleCheckOnly('customer_account.register_social'),
            ],
            erasures: [{ action: 'customer_account.anonymized', objectType: 'customer_account' }],
          },
        ],
      }),
    );
    expect(sealed.writersByAction.has('customer_account.anonymized')).toBe(false);
  });
});

describe('sealForms — erasures a manifest lists in erasureActions (189 D-296.13, FR-066, #2189)', () => {
  const WIDGET_ERASED = { action: 'widget.anonymized', objectType: 'widget' } as const;
  const withFieldSetErasure: Partial<FormSealInput> = {
    writers: [{ moduleId: 'widgets', set: WIDGET, writers: [writer(WIDGET_CREATE), writer(WIDGET_UPDATE)], erasures: [WIDGET_ERASED] }],
  };
  const listed = (...entries: readonly (readonly [moduleId: string, action: string])[]): Partial<FormSealInput> => ({
    erasureActions: entries.map(([moduleId, action]) => ({ moduleId, action })),
  });

  it('joins the field-set erasures: one sorted set, each action with the module that listed it', () => {
    const sealed = sealForms(input({ ...withFieldSetErasure, ...listed(['widgets', 'widget.erase_for_account']) }));
    expect([...sealed.erasureActions]).toEqual(['widget.anonymized', 'widget.erase_for_account']);
    expect(sealed.erasures).toEqual([
      { action: 'widget.anonymized', moduleId: 'widgets' },
      { action: 'widget.erase_for_account', moduleId: 'widgets' },
    ]);
  });

  it('admits an action in a namespace no composed module declares hookable actions in — the forms and returns shape', () => {
    const sealed = sealForms(input(listed(['other_core', 'gizmo.erase_for_account'])));
    expect(sealed.erasures).toEqual([{ action: 'gizmo.erase_for_account', moduleId: 'other_core' }]);
    expect(sealed.writersByAction.has('gizmo.erase_for_account')).toBe(false);
  });

  it('declares nothing when no manifest lists one', () => {
    expect(sealForms(input(listed())).erasures).toEqual([]);
  });

  it('duplicate-erasure-action: two modules list one action, naming the second', () => {
    const error = refusal(listed(['widgets', 'gizmo.erase'], ['other_core', 'gizmo.erase']));
    expect(error).toMatchObject({ code: 'duplicate-erasure-action', moduleId: 'widgets', fieldSet: undefined });
    expect(error.message).toMatch(/'other_core'.*'widgets'.*gizmo\.erase/u);
  });

  it('erasure-owner-mismatch: an action in another module’s hookable namespace', () => {
    const error = refusal(listed(['other_core', 'widget.erase_for_account']));
    expect(error).toMatchObject({ code: 'erasure-owner-mismatch', moduleId: 'other_core' });
    expect(error.message).toMatch(/namespace 'widget' of 'widgets'/u);
  });

  it('erasure-owner-mismatch: an overlay claims a namespace another module lists erasures in, with no hookable action behind it — the forms and returns shape (#2224)', () => {
    // `returns` declares no hookable action, so only its own listing marks
    // `return_case` as its namespace; an overlay must not be minted a grant in it.
    for (const overlay of ['acme_returns', 'zeta_returns']) {
      const error = refusal(listed(['returns', 'return_case.erase_personal_data'], [overlay, 'return_case.erase_everything']));
      expect(error).toMatchObject({ code: 'erasure-owner-mismatch' });
      expect(error.message).toMatch(/return_case/u);
    }
  });

  it("erasure-owner-mismatch names the overlay, not the core module, whichever sorts first (#2256)", () => {
    // `acme` (a deployment overlay) sorts before `returns` (core): the core
    // module's claim on its namespace wins, so the refusal points the operator
    // at the overlay's manifest.
    const error = refusal({
      ...listed(['acme', 'return_case.erase_everything'], ['returns', 'return_case.erase_personal_data']),
      origins: { ...ORIGINS, returns: 'core', acme: 'deployment' },
    });
    expect(error).toMatchObject({ code: 'erasure-owner-mismatch', moduleId: 'acme' });
    expect(error.message).toMatch(/'returns' declares erasures in namespace 'return_case'/u);
  });

  it('admits several erasures one module lists in its own namespace', () => {
    const sealed = sealForms(input(listed(['returns', 'return_case.erase_personal_data'], ['returns', 'return_case.guest_data.erase'])));
    expect(sealed.erasures.map((entry) => entry.moduleId)).toEqual(['returns', 'returns']);
  });

  it('erasure-owner-mismatch: another module’s hookable action', () => {
    const error = refusal(listed(['other_core', 'widget.update']));
    expect(error).toMatchObject({ code: 'erasure-owner-mismatch', moduleId: 'other_core' });
    expect(error.message).toMatch(/hookable action of 'widgets'/u);
  });

  it('erasure-is-writer: an action some module lists in ruleCheckActions', () => {
    const own = refusal({ ...listed(['widgets', 'widget.bulk_update.item']), ruleCheckActions: [{ moduleId: 'widgets', action: 'widget.bulk_update.item' }] });
    expect(own).toMatchObject({ code: 'erasure-is-writer', moduleId: 'widgets' });
    const foreign = refusal({ ...listed(['widgets', 'gizmo.purge']), ruleCheckActions: [{ moduleId: 'other_core', action: 'gizmo.purge' }] });
    expect(foreign).toMatchObject({ code: 'erasure-is-writer', moduleId: 'widgets' });
    expect(foreign.message).toMatch(/'other_core'/u);
  });

  it('erasure-is-writer: an action registered as a writer of a field set', () => {
    const error = refusal(listed(['widgets', 'widget.update']));
    expect(error).toMatchObject({ code: 'erasure-is-writer', moduleId: 'widgets' });
    expect(error.message).toMatch(/widget\.update/u);
  });

  it('erasure-declared-twice: an action a field set also declares an erasure', () => {
    const error = refusal({ ...withFieldSetErasure, ...listed(['widgets', 'widget.anonymized']) });
    expect(error).toMatchObject({ code: 'erasure-declared-twice', moduleId: 'widgets' });
    expect(error.message).toMatch(/widget\.anonymized/u);
  });
});

describe('sealForms — slot write permissions (#2099, D-300.91, field-slots.md §4)', () => {
  const PERMISSIONS = { widgets: ['widgets:secret', 'widgets:code'], acme: ['acme:code'], acme_two: ['acme_two:code'] };
  const slot = (moduleId: string, actions: readonly string[], writePermissions: Record<string, string>) => ({ moduleId, actions, writePermissions });

  it('maps each hooked writer to its field set: one entry per field set, module and key, sorted', () => {
    const sealed = sealForms(
      input({
        permissionsByModule: PERMISSIONS,
        slotWritePermissions: [
          slot('acme', ['widget.update'], { erp: 'acme:code', alpha: 'widgets:code' }),
          slot('acme', ['widget.create'], { erp: 'acme:code', alpha: 'widgets:code' }),
        ],
      }),
    );
    expect(sealed.slotWritePermissions.get('widget')).toEqual([
      { moduleId: 'acme', key: 'alpha', writePermission: 'widgets:code' },
      { moduleId: 'acme', key: 'erp', writePermission: 'acme:code' },
    ]);
  });

  it('seals the same model whatever order the hooks registered in', () => {
    const entries = [slot('acme_two', ['widget.update'], { b: 'acme_two:code' }), slot('acme', ['widget.create'], { a: 'acme:code' })];
    const forward = sealForms(input({ permissionsByModule: PERMISSIONS, slotWritePermissions: entries })).slotWritePermissions.get('widget');
    const backward = sealForms(input({ permissionsByModule: PERMISSIONS, slotWritePermissions: [...entries].reverse() })).slotWritePermissions.get('widget');
    expect(backward).toEqual(forward);
    expect(forward?.map((entry) => entry.moduleId)).toEqual(['acme', 'acme_two']);
  });

  it('records nothing for a hook on an action that writes no field set', () => {
    const sealed = sealForms(input({ permissionsByModule: PERMISSIONS, slotWritePermissions: [slot('acme', ['widget.bulk_update.item'], { erp: 'acme:code' })] }));
    expect(sealed.slotWritePermissions.size).toBe(0);
  });

  it('refuses slot-write-permission-conflict when two hooks give one key different codes', () => {
    expect(
      refusal({
        permissionsByModule: PERMISSIONS,
        slotWritePermissions: [slot('acme', ['widget.create'], { erp: 'acme:code' }), slot('acme', ['widget.update'], { erp: 'widgets:code' })],
      }),
    ).toMatchObject({ code: 'slot-write-permission-conflict', moduleId: 'acme', fieldSet: 'widget', field: 'acme.erp' });
  });

  it('admits the same code twice, from two hooks on one key', () => {
    const sealed = sealForms(
      input({
        permissionsByModule: PERMISSIONS,
        slotWritePermissions: [slot('acme', ['widget.create'], { erp: 'acme:code' }), slot('acme', ['widget.update'], { erp: 'acme:code' })],
      }),
    );
    expect(sealed.slotWritePermissions.get('widget')).toEqual([{ moduleId: 'acme', key: 'erp', writePermission: 'acme:code' }]);
  });

  it('refuses partial-slot-write-permission when a key is guarded on some of the set’s hooked actions and not on others', () => {
    // Issue #2125 review: the form would be served the code and lock the field,
    // while `widget.update` accepts the write without it.
    const refused = refusal({
      permissionsByModule: PERMISSIONS,
      slotWritePermissions: [slot('acme', ['widget.create'], { erp: 'acme:code' }), slot('acme', ['widget.update'], {})],
    });
    expect(refused).toMatchObject({ code: 'partial-slot-write-permission', moduleId: 'acme', fieldSet: 'widget', field: 'acme.erp' });
    expect(refused.message).toContain('widget.update');
    // Whatever order the hooks registered in.
    expect(
      refusal({
        permissionsByModule: PERMISSIONS,
        slotWritePermissions: [slot('acme', ['widget.update'], {}), slot('acme', ['widget.create'], { erp: 'acme:code' })],
      }).code,
    ).toBe('partial-slot-write-permission');
  });

  it('admits a key every hooked action of the set guards with the same code', () => {
    const sealed = sealForms(
      input({
        permissionsByModule: PERMISSIONS,
        slotWritePermissions: [slot('acme', ['widget.create'], { erp: 'acme:code' }), slot('acme', ['widget.update'], { erp: 'acme:code' }), slot('acme', ['widget.update'], {})],
      }),
    );
    expect(sealed.slotWritePermissions.get('widget')).toEqual([{ moduleId: 'acme', key: 'erp', writePermission: 'acme:code' }]);
  });

  it('admits a key no hook guards, and serves nothing for it', () => {
    const sealed = sealForms(
      input({ permissionsByModule: PERMISSIONS, slotWritePermissions: [slot('acme', ['widget.create'], {}), slot('acme', ['widget.update'], {})] }),
    );
    expect(sealed.slotWritePermissions.get('widget') ?? []).toEqual([]);
  });

  it('judges each module’s hooked actions apart: another module’s unguarded hook does not make a key partial', () => {
    const sealed = sealForms(
      input({
        permissionsByModule: PERMISSIONS,
        slotWritePermissions: [slot('acme', ['widget.create', 'widget.update'], { erp: 'acme:code' }), slot('acme_two', ['widget.update'], {})],
      }),
    );
    expect(sealed.slotWritePermissions.get('widget')).toEqual([{ moduleId: 'acme', key: 'erp', writePermission: 'acme:code' }]);
  });

  it('refuses undeclared-slot-write-permission for a code neither the module nor a dependency declares', () => {
    // `acme_two` declares it, and `acme` does not depend on `acme_two`.
    expect(
      refusal({ permissionsByModule: PERMISSIONS, slotWritePermissions: [slot('acme', ['widget.update'], { erp: 'acme_two:code' })] }),
    ).toMatchObject({ code: 'undeclared-slot-write-permission', moduleId: 'acme', fieldSet: 'widget', field: 'acme.erp' });
    expect(
      refusal({ permissionsByModule: PERMISSIONS, slotWritePermissions: [slot('acme', ['widget.update'], { erp: 'nobody:code' })] }).code,
    ).toBe('undeclared-slot-write-permission');
  });

  it('refuses every code when the root hands no per-module permissions', () => {
    expect(refusal({ slotWritePermissions: [slot('acme', ['widget.update'], { erp: 'acme:code' })] }).code).toBe('undeclared-slot-write-permission');
  });
});

describe('sealForms — slot projections (193 T150, issue #2080, field-overrides.md §3)', () => {
  const Slice = z.strictObject({ policy: z.enum(['near', 'far']).nullable().optional(), note: z.string().optional() });
  type Entry = SlotProjectionDeclaration['entries'][number];
  const entry = (extra: Partial<Entry> = {}): Entry => ({ key: 'kind', from: 'policy', project: () => 'a', current: async () => null, ...extra });
  const projection = (moduleId: string, extra: Partial<SlotProjectionDeclaration> = {}) => ({
    moduleId,
    hookId: extra.hookId ?? 'erp-kind',
    projection: {
      hookId: 'erp-kind',
      on: ['widget.update'],
      schema: Slice,
      fieldSet: WIDGET,
      mismatchCode: 'ACME_KIND_MISMATCH',
      entries: [entry()],
      // `widget.create` writes `kind` too, outside `on` (D-300.80).
      unprojected: [{ action: 'widget.create', reason: 'A widget is created before its ERP tier is known.' }],
      ...extra,
    } satisfies SlotProjectionDeclaration,
  });
  const derivable = [writer(WIDGET_CREATE), writer(WIDGET_UPDATE, { derivedInput: true })];
  const codes = [
    { moduleId: 'acme', code: 'ACME_KIND_MISMATCH' },
    { moduleId: 'acme_two', code: 'ACME_KIND_MISMATCH' },
  ];
  const projected = (extra: Partial<FormSealInput> = {}): Partial<FormSealInput> => ({
    writers: [{ moduleId: 'widgets', set: WIDGET, writers: derivable }],
    errorCodes: codes,
    projections: [projection('acme')],
    ...extra,
  });
  /** The refusal, held to name the module, the hook, the field set and the key. */
  const named = (extra: Partial<FormSealInput>, code: string, moduleId = 'acme', hookId = 'erp-kind', field = 'kind') => {
    const error = refusal(projected(extra));
    expect(error).toMatchObject({ code, moduleId, fieldSet: 'widget', field });
    expect(error.message).toContain(`'${hookId}'`);
    return error;
  };

  it('seals a valid projection, and plans it on the actions of its on', () => {
    const sealed = sealForms(input(projected()));
    const plans = sealed.projectionsByAction.get('widget.update');
    expect(plans?.map((plan) => [plan.moduleId, plan.hookId, plan.writer?.on.action])).toEqual([['acme', 'erp-kind', 'widget.update']]);
    expect(sealed.projectionsByAction.has('widget.create')).toBe(false);
  });

  it('seals a projected slot key guarded by a write permission: both the plan and the permission (#2080 with #2099)', () => {
    const sealed = sealForms(
      input(
        projected({
          permissionsByModule: { acme: ['acme:policy'] },
          slotWritePermissions: [{ moduleId: 'acme', actions: ['widget.update'], writePermissions: { policy: 'acme:policy' } }],
        }),
      ),
    );
    expect(sealed.projectionsByAction.get('widget.update')?.map((plan) => plan.hookId)).toEqual(['erp-kind']);
    expect(sealed.slotWritePermissions.get('widget')).toEqual([{ moduleId: 'acme', key: 'policy', writePermission: 'acme:policy' }]);
  });

  it('projection-unknown-field: an unknown key, an alias, a family member, an uncomposed field set', () => {
    named({ projections: [projection('acme', { entries: [entry({ key: 'colour' })] })] }, 'projection-unknown-field', 'acme', 'erp-kind', 'colour');
    named({ projections: [projection('acme', { entries: [entry({ key: 'oldCode' })] })] }, 'projection-unknown-field', 'acme', 'erp-kind', 'oldCode');
    named(
      { projections: [projection('acme', { entries: [entry({ key: 'attributeValues.color' })] })] },
      'projection-unknown-field',
      'acme',
      'erp-kind',
      'attributeValues.color',
    );
    const gadget = defineFieldSet({ id: 'gadget', ownerModuleId: 'gadgets', fields: [{ key: 'kind', type: 'string', required: false, accepts: [] }] });
    const error = refusal(projected({ projections: [projection('acme', { fieldSet: gadget })] }));
    expect(error).toMatchObject({ code: 'projection-unknown-field', moduleId: 'acme', fieldSet: 'gadget', field: 'kind' });
  });

  it('projection-unknown-slot-key: from is not a key of the slot schema', () => {
    named({ projections: [projection('acme', { entries: [entry({ from: 'tier' })] })] }, 'projection-unknown-slot-key');
  });

  it('projection-never-written: no action of on writes the key', () => {
    const writes = ALL_KEYS.filter((key) => key !== 'kind');
    named(
      { writers: [{ moduleId: 'widgets', set: WIDGET, writers: [writer(WIDGET_CREATE), writer(WIDGET_UPDATE, { writes, derivedInput: true })] }] },
      'projection-never-written',
    );
  });

  it('projection-scoped-writer: a scoped writer of on writes the key', () => {
    named(
      { writers: [{ moduleId: 'widgets', set: WIDGET, writers: [writer(WIDGET_CREATE), writer(WIDGET_UPDATE, { scoped: true, derivedInput: true })] }] },
      'projection-scoped-writer',
    );
  });

  it('projection-writer-not-derivable: a writer of on writes the key without derivedInput', () => {
    named({ writers: [{ moduleId: 'widgets', set: WIDGET, writers: [writer(WIDGET_CREATE), writer(WIDGET_UPDATE)] }] }, 'projection-writer-not-derivable');
  });

  it('derived-input-rule-check-only: a rule-check-only writer registers derivedInput', () => {
    const error = refusal({
      writers: [{ moduleId: 'widgets', set: WIDGET, writers: [writer(WIDGET_CREATE), writer(WIDGET_UPDATE), writer(WIDGET_BULK, { ruleCheckOnly: true, derivedInput: true })] }],
    });
    expect(error).toMatchObject({ code: 'derived-input-rule-check-only', moduleId: 'widgets', fieldSet: 'widget' });
    expect(error.message).toContain('widget.bulk_update.item');
  });

  it('projection-code-undeclared: the mismatch code is not in the module’s errorCodes', () => {
    named({ errorCodes: [{ moduleId: 'acme_two', code: 'ACME_KIND_MISMATCH' }] }, 'projection-code-undeclared');
  });

  it('projection-conflict: two modules project onto one key, presence-blind', () => {
    const registry = new FormRegistry({ permissionChecker: () => undefined, isPresent: (moduleId) => moduleId !== 'acme_two' });
    registry.registerFieldSets('widgets', [{ set: WIDGET, writers: derivable }]);
    const { writers: _writers, formats: _formats, ...rest } = input(projected({ projections: [projection('acme'), projection('acme_two', { hookId: 'erp-kind-two' })] }));
    let error: unknown;
    try {
      registry.seal(rest);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(FormCompositionError);
    expect(error).toMatchObject({ code: 'projection-conflict', moduleId: 'acme_two', fieldSet: 'widget', field: 'kind' });
    expect((error as Error).message).toContain("'erp-kind-two'");
    expect((error as Error).message).toContain("'erp-kind'");
  });

  it('projection-conflict: two entries of one module onto one key', () => {
    named({ projections: [projection('acme', { entries: [entry(), entry({ from: 'note' })] })] }, 'projection-conflict');
  });

  describe('the writers outside on (D-300.80, issue #2080)', () => {
    const bulk = writer(WIDGET_BULK, { ruleCheckOnly: true });
    const withBulk = { writers: [{ moduleId: 'widgets', set: WIDGET, writers: [...derivable, bulk] }] };
    const listed = (...actions: string[]) => actions.map((action) => ({ action, reason: `'${action}' keeps the kind it is given.` }));

    it('seals when every writer of the key outside on is listed in unprojected, a rule-check-only one included', () => {
      expect(() => sealForms(input(projected({ ...withBulk, projections: [projection('acme', { unprojected: listed('widget.create', 'widget.bulk_update.item') })] })))).not.toThrow();
    });

    it('projection-unlisted-writer: a hookable writer of the key is neither in on nor in unprojected', () => {
      const error = named({ projections: [projection('acme', { unprojected: [] })] }, 'projection-unlisted-writer');
      expect(error.message).toContain('widget.create');
      const { unprojected: _listed, ...bare } = projection('acme').projection;
      named({ projections: [{ moduleId: 'acme', hookId: 'erp-kind', projection: bare }] }, 'projection-unlisted-writer');
    });

    it('projection-unlisted-writer: a rule-check-only writer of the key is held too', () => {
      const error = named(withBulk, 'projection-unlisted-writer');
      expect(error.message).toContain('widget.bulk_update.item');
    });

    it('projection-unlisted-writer: holds only writers of the projected key', () => {
      const narrow = writer(WIDGET_BULK, { ruleCheckOnly: true, writes: ['name'] });
      expect(() => sealForms(input(projected({ writers: [{ moduleId: 'widgets', set: WIDGET, writers: [...derivable, narrow] }] })))).not.toThrow();
    });

    it('projection-unprojected-unknown: an action that is no writer of the set, or does not write the key', () => {
      const error = named({ projections: [projection('acme', { unprojected: listed('widget.create', 'widget.archive') })] }, 'projection-unprojected-unknown');
      expect(error.message).toContain('widget.archive');
      const narrow = writer(WIDGET_BULK, { ruleCheckOnly: true, writes: ['name'] });
      named(
        {
          writers: [{ moduleId: 'widgets', set: WIDGET, writers: [...derivable, narrow] }],
          projections: [projection('acme', { unprojected: listed('widget.create', 'widget.bulk_update.item') })],
        },
        'projection-unprojected-unknown',
      );
    });

    it('projection-unprojected-unknown: an action already in on, or one listed twice', () => {
      const inOn = named({ projections: [projection('acme', { unprojected: listed('widget.create', 'widget.update') })] }, 'projection-unprojected-unknown');
      expect(inOn.message).toContain('widget.update');
      named({ projections: [projection('acme', { unprojected: listed('widget.create', 'widget.create') })] }, 'projection-unprojected-unknown');
    });

    it('is presence-blind, as the rest of the projection seal', () => {
      const registry = new FormRegistry({ permissionChecker: () => undefined, isPresent: (moduleId) => moduleId !== 'acme' });
      registry.registerFieldSets('widgets', [{ set: WIDGET, writers: derivable }]);
      const { writers: _writers, formats: _formats, ...rest } = input(projected({ projections: [projection('acme', { unprojected: [] })] }));
      expect(() => registry.seal(rest)).toThrow(expect.objectContaining({ code: 'projection-unlisted-writer' }));
    });
  });
});

describe('sealForms — family members (193 T065a, D-300.84 to D-300.86; field-overrides.md §1, §3)', () => {
  const ITEM = defineFieldSet({
    id: 'item',
    ownerModuleId: 'items',
    fields: [
      { key: 'name', type: 'string', required: false, accepts: ['label', 'help', 'position'] },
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
  const ITEM_CREATE = defineAdminForm({
    id: 'item.create',
    fieldSet: 'item',
    mode: 'create',
    sections: [
      { key: 'main', keys: ['name'] },
      { key: 'attributes', keys: ['attributeValues.*'] },
    ],
  });
  const ITEM_QUICK = defineAdminForm({ id: 'item.quick', fieldSet: 'item', mode: 'create', sections: [{ key: 'main', keys: ['name'] }] });

  const items = (extra: Partial<FormSealInput> = {}): FormSealInput =>
    input({
      fieldSets: [{ moduleId: 'items', set: ITEM }],
      adminForms: [
        { moduleId: 'items', form: ITEM_EDIT },
        { moduleId: 'items', form: ITEM_CREATE },
        { moduleId: 'items', form: ITEM_QUICK },
      ],
      hookableActions: [],
      moduleDependencies: { items: [], acme: ['items'], acme_two: ['items'] },
      writers: [],
      ...extra,
    });
  const refuse = (extra: Partial<FormSealInput>): FormCompositionError => {
    try {
      sealForms(items(extra));
    } catch (error) {
      if (error instanceof FormCompositionError) return error;
      throw error;
    }
    throw new Error('sealForms did not refuse');
  };
  const moving = (position: NonNullable<FieldOverride['position']>, target = 'item.attributeValues.color') =>
    refuse({ formOverrides: [override('acme', { target, position })] });

  it('a member override with no forms applies to every form that shows its family, and to no other (D-300.84)', () => {
    const sealed = sealForms(items({ formOverrides: [override('acme', { target: 'item.attributeValues.color', labelKey: 'a.b' })] }));
    const [member] = sealed.fieldSets.get('item')!.overrides;
    expect(member).toMatchObject({ fieldKey: 'attributeValues.color', forms: ['item.create', 'item.edit'] });
  });

  it('admits a member position before or after a sibling of the same family (D-300.85)', () => {
    expect(() =>
      sealForms(
        items({
          formOverrides: [
            override('acme', { target: 'item.attributeValues.color', position: { after: 'attributeValues.size' } }),
            override('acme', { target: 'item.attributeValues.weight', position: { before: 'attributeValues.color' } }),
          ],
        }),
      ),
    ).not.toThrow();
  });

  it('unknown-section: a member position that names a section, with or without an anchor', () => {
    expect(moving({ section: 'attributes' })).toMatchObject({ code: 'unknown-section', moduleId: 'acme', field: 'attributeValues.color' });
    expect(moving({ section: 'attributes', after: 'attributeValues.size' }).code).toBe('unknown-section');
  });

  it('unknown-field: a member anchored on a declared key, on itself, or on a member of another family', () => {
    expect(moving({ after: 'name' })).toMatchObject({ code: 'unknown-field', field: 'name' });
    expect(moving({ before: 'attributeValues.*' }).code).toBe('unknown-field');
    expect(moving({ after: 'attributeValues.color' }).code).toBe('unknown-field');
    expect(moving({ after: 'optionValues.red' }).code).toBe('unknown-field');
  });

  it('unknown-field: a declared key anchored on a member, as before', () => {
    expect(moving({ after: 'attributeValues.color' }, 'item.name')).toMatchObject({ code: 'unknown-field', field: 'attributeValues.color' });
  });

  it('override-conflict: two modules set label on one member of one form', () => {
    expect(
      refuse({
        formOverrides: [
          override('acme', { target: 'item.attributeValues.color', labelKey: 'a.b' }),
          override('acme_two', { target: 'item.attributeValues.color', forms: ['item.edit'], labelKey: 'c.d' }),
        ],
      }),
    ).toMatchObject({ code: 'override-conflict', field: 'attributeValues.color' });
  });

  it('unknown-field: a familyMembers source on a key that is not a family of the registered set (D-300.86)', () => {
    const live = (): Promise<readonly string[]> => Promise.resolve([]);
    expect(() => sealForms(items({ writers: [{ moduleId: 'items', set: ITEM, writers: [], familyMembers: { 'attributeValues.*': live } }] }))).not.toThrow();
    expect(refuse({ writers: [{ moduleId: 'items', set: ITEM, writers: [], familyMembers: { name: live } }] })).toMatchObject({ code: 'unknown-field', field: 'name' });
    expect(refuse({ writers: [{ moduleId: 'items', set: ITEM, writers: [], familyMembers: { 'colour.*': live } }] })).toMatchObject({ code: 'unknown-field', field: 'colour.*' });
  });
});
