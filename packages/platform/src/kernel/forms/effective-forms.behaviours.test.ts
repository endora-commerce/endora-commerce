import { describe, expect, it } from 'vitest';
import { EffectiveFormsResponseSchema, type ModuleOrigin } from '@endora-commerce/contracts';
import { computeEffectiveForms } from './effective-forms.js';
import { sealForms, type FormSealInput } from './seal.js';

/**
 * Issue #2098 (`specs/193-admin-form-extensions/` R-13, R-14,
 * `contracts/field-rules.md` §4): each served form names the non-owner modules
 * the admin kit may apply a `fieldBehaviours` entry of — the deployment's
 * modules and the packages granted its field set — with presence applied, so a
 * module that is off is absent (Principle XVII).
 */

const ORIGINS: Record<string, ModuleOrigin> = {
  widgets: 'core',
  other_core: 'core',
  zeta: 'deployment',
  acme: 'deployment',
  vendor_pim: 'package',
  vendor_crm: 'package',
};

function input(extra: Partial<FormSealInput> = {}): FormSealInput {
  return {
    fieldSets: [
      {
        moduleId: 'widgets',
        set: { id: 'widget', ownerModuleId: 'widgets', fields: [{ key: 'name', type: 'string', required: false, accepts: ['label', 'behaviour'] }] },
      },
    ],
    adminForms: [{ moduleId: 'widgets', form: { id: 'widget.edit', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['name'] }] } }],
    formOverrides: [],
    inputControls: [],
    hookableActions: [],
    moduleDependencies: { widgets: [], other_core: ['widgets'], zeta: ['widgets'], acme: ['widgets'], vendor_pim: ['widgets'], vendor_crm: ['widgets'] },
    permissionCodes: [],
    formOverrideGrants: { widget: [{ moduleId: 'vendor_pim', packageName: '@vendor/pim', reason: 'PIM derives names.' }] },
    origins: ORIGINS,
    installedPackageNames: { vendor_pim: '@vendor/pim', vendor_crm: '@vendor/crm' },
    writers: [],
    formats: [],
    ...extra,
  };
}

const served = (isPresent: (moduleId: string) => boolean, extra: Partial<FormSealInput> = {}) =>
  EffectiveFormsResponseSchema.parse(computeEffectiveForms(sealForms(input(extra)), isPresent, [])).forms[0]!;

describe('effective forms — behaviourModules (#2098)', () => {
  it('lists the deployment modules and the granted package, sorted, never the owner, a core module or an ungranted package', () => {
    expect(served(() => true).behaviourModules).toEqual(['acme', 'vendor_pim', 'zeta']);
  });

  it('applies presence: an off deployment module and an off grant holder are absent (R-14, XVII)', () => {
    expect(served((id) => id !== 'acme' && id !== 'vendor_pim').behaviourModules).toEqual(['zeta']);
  });

  it('omits the list when no module is admitted', () => {
    expect(served(() => true, { origins: { widgets: 'core', other_core: 'core' }, formOverrideGrants: {} })).not.toHaveProperty('behaviourModules');
  });
});
