import {
  FIELD_OVERRIDE_KINDS,
  SERVER_ENFORCED_OVERRIDES,
  type FieldOverrideKind,
  type FormExtensionsField,
  type FormExtensionsOverride,
  type FormExtensionsResponse,
} from '@endora-commerce/contracts';
import { byCodePoint } from './rules.js';
import type { SealedFieldSet, SealedForm, SealedForms, SealedOverride } from './seal.js';

/**
 * The form-extensions read (`specs/193-admin-form-extensions/` FR-072, US7,
 * D-300.68, `contracts/form-extensions-screen.md` §2 – §3): a declaration
 * report for `/platform/form-extensions`, not a render. Every sealed form is
 * listed whatever its modules' presence, and every module that overrides a
 * field on it is listed with its live state (`isPresent`), never dropped —
 * the opposite of {@link computeEffectiveForms}, which serves only what is in
 * force. Pure, and read per request: the sealed model is frozen and presence
 * is asked once per module, so there is nothing to memoise or invalidate.
 *
 * Overrides are placed per form by the rule `overriddenBy` uses, without its
 * presence filter: a server-enforced kind on every form that shows the field,
 * a presentation kind only on the forms in the override's `forms`. Slot
 * fields and the operator layer are not here (§4).
 */

const SERVER_KINDS: ReadonlySet<FieldOverrideKind> = new Set(SERVER_ENFORCED_OVERRIDES);

const byKindOrder = (a: FieldOverrideKind, b: FieldOverrideKind): number => FIELD_OVERRIDE_KINDS.indexOf(a) - FIELD_OVERRIDE_KINDS.indexOf(b);

function fieldOverrides(set: SealedFieldSet, form: SealedForm, key: string, enabled: (moduleId: string) => boolean): FormExtensionsOverride[] {
  const by = new Map<string, { origin: SealedOverride['origin']; kinds: Set<FieldOverrideKind> }>();
  for (const sealed of set.overrides) {
    if (sealed.fieldKey !== key) continue;
    const kinds = sealed.kinds.filter((kind) => SERVER_KINDS.has(kind) || sealed.forms.includes(form.id));
    if (kinds.length === 0) continue;
    const entry = by.get(sealed.moduleId) ?? { origin: sealed.origin, kinds: new Set<FieldOverrideKind>() };
    for (const kind of kinds) entry.kinds.add(kind);
    by.set(sealed.moduleId, entry);
  }
  return [...by]
    .sort(([a], [b]) => byCodePoint(a, b))
    .map(([module, entry]) => ({ module, origin: entry.origin, kinds: [...entry.kinds].sort(byKindOrder), moduleEnabled: enabled(module) }));
}

/** The response for the current presence; `isPresent` is asked once per module. */
export function computeFormExtensions(sealed: SealedForms, isPresent: (moduleId: string) => boolean): FormExtensionsResponse {
  const states = new Map<string, boolean>();
  const enabled = (moduleId: string): boolean => {
    let state = states.get(moduleId);
    if (state === undefined) {
      state = isPresent(moduleId);
      states.set(moduleId, state);
    }
    return state;
  };
  return {
    forms: sealed.forms.map((form) => {
      const set = sealed.fieldSets.get(form.fieldSet)!;
      const fields = form.sections.flatMap((section) =>
        section.keys.map((key): FormExtensionsField => {
          const field = set.field(key)!;
          return {
            key,
            section: section.key,
            type: field.type,
            required: field.required,
            accepts: [...field.accepts],
            overrides: fieldOverrides(set, form, key, enabled),
          };
        }),
      );
      return {
        id: form.id,
        fieldSet: form.fieldSet,
        mode: form.mode,
        owner: { module: set.ownerModuleId, moduleEnabled: enabled(set.ownerModuleId) },
        declaredBy: { module: form.moduleId, moduleEnabled: enabled(form.moduleId) },
        fields,
      };
    }),
  };
}
