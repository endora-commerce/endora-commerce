import { describe, expect, it } from 'vitest';
import {
  EffectiveFormsResponseSchema,
  hookableAction,
  type FieldCondition,
  type FieldOverride,
  type ModuleOrigin,
} from '@endora-commerce/contracts';
import { REQUIRED_WHEN_CONTRIBUTION_VECTORS } from '@endora-commerce/contracts/admin-forms.vectors';
import { computeEffectiveForms } from './effective-forms.js';
import { sealForms } from './seal.js';

/**
 * Issue #2129, D-300.94 (`contracts/field-overrides.md` §2, `field-rules.md`
 * §5 – §6): the effective forms serve every present module's `requiredWhen`
 * on its own, as `requiredWhenConditions`, in `forms[].fields` and in
 * `fieldSets[].fields`. The deprecated combined `requiredWhen` stays beside it
 * while `{ any: [...] }` fits the condition caps; two contributions that only
 * fit apart still compose, and the response still parses.
 */

const OWNER = 'contacts';
const UPDATE = hookableAction<unknown>('contact.update', 'contact', ['beforeCommit']);
const KEYS = ['firstName', 'lastName', 'email'] as const;

function sealed(contributions: readonly { moduleId: string; requiredWhen: FieldCondition }[]) {
  const modules = [...new Set(contributions.map((contribution) => contribution.moduleId))];
  const origins: Record<string, ModuleOrigin> = { [OWNER]: 'core' };
  const moduleDependencies: Record<string, readonly string[]> = { [OWNER]: [] };
  for (const id of modules) {
    origins[id] = 'deployment';
    moduleDependencies[id] = [OWNER];
  }
  return sealForms({
    fieldSets: [
      {
        moduleId: OWNER,
        set: { id: 'contact', ownerModuleId: OWNER, fields: KEYS.map((key) => ({ key, type: 'string' as const, required: false, accepts: ['requiredWhen' as const] })) },
      },
    ],
    adminForms: [{ moduleId: OWNER, form: { id: 'contact.edit', fieldSet: 'contact', mode: 'edit', sections: [{ key: 'main', keys: [...KEYS] }] } }],
    formOverrides: contributions.map(({ moduleId, requiredWhen }) => ({ moduleId, override: { target: 'contact.lastName', requiredWhen, reason: 'Because.' } as FieldOverride })),
    inputControls: [],
    hookableActions: [{ moduleId: OWNER, action: 'contact.update', objectType: 'contact', phases: ['beforeCommit'] }],
    moduleDependencies,
    permissionCodes: [],
    origins,
    installedPackageNames: {},
    writers: [{ moduleId: OWNER, set: { id: 'contact', ownerModuleId: OWNER, fields: [] }, writers: [{ on: UPDATE, mode: 'update', writes: [...KEYS], project: () => ({ after: {}, changed: [] }) }] }],
    formats: [],
  });
}

describe('effective forms — requiredWhen per contribution (#2129, D-300.94)', () => {
  for (const vector of REQUIRED_WHEN_CONTRIBUTION_VECTORS) {
    it(`${vector.name}: the response parses and serves each contribution`, () => {
      const response = computeEffectiveForms(sealed(vector.contributions), () => true, []);
      const parsed = EffectiveFormsResponseSchema.safeParse(response);
      expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues.slice(0, 2))).toBe(true);
      const conditions = vector.contributions.map((contribution) => contribution.requiredWhen);
      const field = response.forms[0]!.fields.find((entry) => entry.key === vector.target)!;
      const rule = response.fieldSets![0]!.fields.find((entry) => entry.key === vector.target)!;
      for (const served of [field, rule]) {
        expect(served.requiredWhenConditions).toEqual(conditions);
        if (vector.combinedServed) expect(served.requiredWhen).toEqual(conditions.length === 1 ? conditions[0] : { any: conditions });
        else expect(served).not.toHaveProperty('requiredWhen');
      }
    });
  }

  it('one module’s top-level any is one contribution, served as declared', () => {
    const vector = REQUIRED_WHEN_CONTRIBUTION_VECTORS.find((entry) => entry.contributions.length === 1)!;
    const field = computeEffectiveForms(sealed(vector.contributions), () => true, []).forms[0]!.fields.find((entry) => entry.key === vector.target)!;
    expect(field.requiredWhenConditions).toEqual([vector.contributions[0]!.requiredWhen]);
    expect(field.requiredWhen).toEqual(vector.contributions[0]!.requiredWhen);
  });

  it('serves two equal contributions twice: no de-duplication', () => {
    const condition: FieldCondition = { field: 'email', op: 'isNotEmpty' };
    const field = computeEffectiveForms(
      sealed([
        { moduleId: 'acme', requiredWhen: condition },
        { moduleId: 'acme_two', requiredWhen: condition },
      ]),
      () => true,
      [],
    ).forms[0]!.fields.find((entry) => entry.key === 'lastName')!;
    expect(field.requiredWhenConditions).toEqual([condition, condition]);
  });

  it('a module switched off takes its contribution with it, and none left serves neither key', () => {
    const vector = REQUIRED_WHEN_CONTRIBUTION_VECTORS[0]!;
    const model = sealed(vector.contributions);
    const one = computeEffectiveForms(model, (moduleId) => moduleId !== 'acme', []).forms[0]!.fields.find((entry) => entry.key === 'lastName')!;
    expect(one.requiredWhenConditions).toEqual([vector.contributions[1]!.requiredWhen]);
    expect(one.requiredWhen).toEqual(vector.contributions[1]!.requiredWhen);
    const none = computeEffectiveForms(model, (moduleId) => moduleId === OWNER, []).forms[0]!.fields.find((entry) => entry.key === 'lastName')!;
    expect(none).not.toHaveProperty('requiredWhenConditions');
    expect(none).not.toHaveProperty('requiredWhen');
  });
});
