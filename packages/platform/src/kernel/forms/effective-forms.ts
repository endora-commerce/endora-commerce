import {
  FieldConditionSchema,
  SLOT_OPERATOR_KINDS,
  applyFieldMoves,
  type FormLayoutMove,
  type EffectiveField,
  type EffectiveFieldRule,
  type EffectiveFieldSetRules,
  type EffectiveFormsResponse,
  type EffectiveMember,
  type EffectiveSlotOverride,
  type EffectiveText,
  type EffectiveValidation,
  type FieldCondition,
  type FieldOverrideKind,
  type FormLayoutOverrideRow,
  type OperatorKind,
} from '@endora-commerce/contracts';
import { familyOf, honouredPosition, operatorKindsOf, requiredOnCreate, rowKeyOn } from './layout-rows.js';
import { byCodePoint, mergeValidation } from './rules.js';
import type { SealedFieldSet, SealedForm, SealedForms, SealedOverride } from './seal.js';

/**
 * The effective forms (`specs/193-admin-form-extensions/` FR-023, FR-052,
 * FR-094, `contracts/field-overrides.md` §2, `operator-form-layout.md` §3,
 * `field-slots.md` §5 step 1): every present form's core fields, each with
 * what is in force on it — layered core → deployment code (or a granted
 * package) → the operator — for the admin to render from. Pure: the registry
 * memoises it per presence snapshot and operator-layer generation.
 *
 * Slot fields are not here: they are admin contributions, laid out by the kit
 * around these core keys, and the server does not know which exist. What the
 * server does know is the operator rows on slot keys (D-300.17): a form
 * carries them as `slots`, each with what survives the checks the server can
 * make — the slot's module is present, the row holds slot kinds only, and its
 * position names a core key or a section of the form — and the kit applies
 * them to the slots it renders.
 */

const SERVER_KINDS: ReadonlySet<FieldOverrideKind> = new Set(['validation', 'requiredWhen', 'writePermission']);

/** The module an operator layout move sorts as (`operator-form-layout.md` §3, R-24.6). */
const OPERATOR_LAYER_MODULE = 'custom_fields';

/**
 * A row in force on `field`, or `null` (operator-form-layout.md §3): every kind
 * it sets must be one the field accepts — a row holding one the field no
 * longer accepts is `no-longer-accepted` and ignored whole — a required field
 * is never hidden, and on a create form nothing effectively required is hidden
 * or read-only (D-300.12). That last is asked per read, with presence: a
 * module that tightens the field to required after the row was written makes
 * the row `no-longer-accepted` while it is present, and the row applies again
 * when it is off.
 */
function rowInForce(
  row: FormLayoutOverrideRow | undefined,
  set: SealedFieldSet,
  form: SealedForm,
  key: string,
  isPresent: (moduleId: string) => boolean,
): { row: FormLayoutOverrideRow; kinds: OperatorKind[] } | null {
  if (row === undefined) return null;
  const field = set.field(key)!;
  const kinds = operatorKindsOf(row);
  if (kinds.some((kind) => !field.accepts.includes(kind))) return null;
  if (row.hidden && field.required) return null;
  if ((row.hidden || row.readOnly) && requiredOnCreate(set, form, key, field, isPresent)) return null;
  return { row, kinds };
}

function effectiveValidation(set: SealedFieldSet, key: string, isPresent: (moduleId: string) => boolean): {
  validation?: EffectiveValidation;
  requiredWhenConditions?: readonly FieldCondition[];
  requiredWhen?: FieldCondition;
  writePermission?: string;
} {
  const contributions = (set.rules.get(key) ?? []).filter((contribution) => contribution.requires.every(isPresent));
  const merged = mergeValidation(contributions.flatMap((c) => (c.validation === undefined ? [] : [{ moduleId: c.moduleId, validation: c.validation }])));
  const validation: { -readonly [K in keyof EffectiveValidation]: EffectiveValidation[K] } = {};
  if (merged.required !== undefined) validation.required = true;
  if (merged.minLength !== undefined) validation.minLength = merged.minLength.value;
  if (merged.maxLength !== undefined) validation.maxLength = merged.maxLength.value;
  if (merged.min !== undefined) validation.min = merged.min.value;
  if (merged.max !== undefined) validation.max = merged.max.value;
  // Every pattern and every format, each held on its own as the check holds
  // it (issue #2030): one expression joined from several modules' sources
  // re-binds a backreference and cannot declare a group name twice. The
  // single keys are the deprecated wire, served only when one is in force.
  if (merged.patterns.length > 0) {
    validation.patterns = merged.patterns.map((pattern) => pattern.value);
    if (merged.patterns.length === 1) validation.pattern = merged.patterns[0]!.value;
  }
  if (merged.options !== undefined) validation.options = [...merged.options.value];
  if (merged.formats.length > 0) {
    validation.formats = merged.formats.map((format) => format.value);
    if (merged.formats.length === 1) validation.format = merged.formats[0]!.value;
  }
  // One contributor's message key is that contributor's sentence for its own rule.
  const keys = new Set(contributions.flatMap((c) => (c.validation?.messageKey === undefined ? [] : [c.validation.messageKey])));
  if (keys.size === 1 && contributions.filter((c) => c.validation !== undefined).length === 1) validation.messageKey = [...keys][0]!;
  // Every present contribution's `requiredWhen`, each as declared and in
  // module order (issue #2129, D-300.94): the check holds each on its own
  // changed fields, and so must the client.
  const conditions = contributions.flatMap((c) => (c.requiredWhen === undefined ? [] : [c.requiredWhen]));
  const writePermission = set.ownerWritePermissions.get(key) ?? contributions.find((c) => c.writePermission !== undefined)?.writePermission;
  const combined = combinedRequiredWhen(conditions);
  return {
    ...(Object.keys(validation).length > 0 ? { validation } : {}),
    ...(conditions.length === 0 ? {} : { requiredWhenConditions: conditions }),
    ...(combined === undefined ? {} : { requiredWhen: combined }),
    ...(writePermission === undefined ? {} : { writePermission }),
  };
}

/**
 * The deprecated combined `requiredWhen`: one contribution as declared,
 * several as `{ any: [...] }` — left out when wrapping them, which adds a level
 * and sums their leaves, would break the condition caps the response holds it to.
 */
function combinedRequiredWhen(conditions: readonly FieldCondition[]): FieldCondition | undefined {
  if (conditions.length === 0) return undefined;
  if (conditions.length === 1) return conditions[0]!;
  const combined: FieldCondition = { any: conditions };
  return FieldConditionSchema.safeParse(combined).success ? combined : undefined;
}

function text(sealed: SealedOverride | undefined, property: 'labelKey' | 'helpKey' | 'placeholderKey'): EffectiveText | undefined {
  const key = sealed?.override[property];
  return sealed === undefined || key === undefined ? undefined : { source: 'code', module: sealed.moduleId, key };
}

function formFields(set: SealedFieldSet, form: SealedForm, isPresent: (moduleId: string) => boolean, rows: ReadonlyMap<string, FormLayoutOverrideRow>): EffectiveField[] {
  const present = set.overrides.filter((sealed) => isPresent(sealed.moduleId));
  const onForm = (key: string) => present.filter((sealed) => sealed.fieldKey === key && sealed.forms.includes(form.id));

  const keys = form.sections.flatMap((section) => [...section.keys]);
  const operator = new Map<string, { row: FormLayoutOverrideRow; kinds: OperatorKind[] }>();
  for (const key of keys) {
    const inForce = rowInForce(rows.get(`${form.id}\0${key}`), set, form, key, isPresent);
    if (inForce !== null) operator.set(key, inForce);
  }

  // Layout (D-300.14): contracts' one implementation. Each key's move is the
  // operator's when the row sets a position the form can honour — sorting as
  // module `custom_fields` (R-24.6) — and otherwise the code override's (one
  // per key and form; a second is `override-conflict`).
  const moves: FormLayoutMove[] = [];
  for (const key of keys) {
    const fromOperator = operator.get(key);
    const honoured = fromOperator === undefined ? undefined : honouredPosition(set, form, fromOperator.row);
    if (honoured !== undefined && honoured !== null) {
      moves.push({ moduleId: OPERATOR_LAYER_MODULE, key, ...honoured });
      continue;
    }
    const code = present.find((sealed) => sealed.fieldKey === key && sealed.forms.includes(form.id) && sealed.override.position !== undefined);
    if (code !== undefined) {
      const { section, before, after } = code.override.position!;
      moves.push({
        moduleId: code.moduleId,
        key,
        ...(section === undefined ? {} : { section }),
        ...(before === undefined ? {} : { before }),
        ...(after === undefined ? {} : { after }),
      });
    }
  }
  const layout = applyFieldMoves(form.sections, moves);

  let order = 0;
  const placed = new Map<string, { section: string; order: number }>();
  for (const section of layout) for (const key of section.keys) placed.set(key, { section: section.key, order: order++ });

  return [...placed.keys()].map((key): EffectiveField => {
    const field = set.field(key)!;
    const overrides = onForm(key);
    const pick = (kind: FieldOverrideKind) => overrides.find((sealed) => sealed.kinds.includes(kind));
    const inForce = operator.get(key);
    const opText = (kind: OperatorKind, value: Readonly<Record<string, string>> | null | undefined): EffectiveText | undefined =>
      inForce !== undefined && inForce.kinds.includes(kind) && value ? { source: 'operator', text: { ...value } } : undefined;
    const label = opText('label', inForce?.row.labels) ?? text(pick('label'), 'labelKey');
    const help = opText('help', inForce?.row.helps) ?? text(pick('help'), 'helpKey');
    const placeholder = opText('placeholder', inForce?.row.placeholders) ?? text(pick('placeholder'), 'placeholderKey');
    const control = pick('control');
    const controlId = control === undefined || (control.controlModuleId !== null && !isPresent(control.controlModuleId)) ? null : control.override.control!;
    const defaulted = pick('default');
    const visible = pick('visibleWhen');
    const hidden = !field.required && (overrides.some((sealed) => sealed.override.hidden === true) || (inForce?.row.hidden ?? false));
    const readOnly = overrides.some((sealed) => sealed.override.readOnly === true) || (inForce?.row.readOnly ?? false);

    // Who overrides it: presentation kinds on this form, server kinds everywhere.
    const by = new Map<string, { origin: SealedOverride['origin']; kinds: Set<FieldOverrideKind> }>();
    for (const sealed of present.filter((s) => s.fieldKey === key)) {
      const kinds = sealed.kinds.filter((kind) => SERVER_KINDS.has(kind) || sealed.forms.includes(form.id));
      if (kinds.length === 0) continue;
      const entry = by.get(sealed.moduleId) ?? { origin: sealed.origin, kinds: new Set<FieldOverrideKind>() };
      for (const kind of kinds) entry.kinds.add(kind);
      by.set(sealed.moduleId, entry);
    }
    const kindOrder = (kinds: Set<FieldOverrideKind>) => [...kinds].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));

    return {
      key,
      ...(label === undefined ? {} : { label }),
      ...(help === undefined ? {} : { help }),
      ...(placeholder === undefined ? {} : { placeholder }),
      section: placed.get(key)!.section,
      order: placed.get(key)!.order,
      ...(defaulted === undefined ? {} : { default: defaulted.override.default }),
      readOnly,
      hidden,
      control: controlId,
      ...(visible === undefined ? {} : { visibleWhen: visible.override.visibleWhen! }),
      ...effectiveValidation(set, key, isPresent),
      overriddenBy: [...by]
        .sort(([a], [b]) => byCodePoint(a, b))
        .map(([module, entry]) => ({ module, origin: entry.origin, kinds: kindOrder(entry.kinds) })),
      operatorKinds: inForce === undefined ? [] : [...inForce.kinds],
    };
  });
}

const ORDER: readonly FieldOverrideKind[] = [
  'label', 'help', 'placeholder', 'position', 'default', 'readOnly', 'hidden', 'control', 'behaviour', 'visibleWhen', 'validation', 'requiredWhen', 'writePermission',
];

/**
 * The operator rows on slot keys of a served form (D-300.17,
 * `field-overrides.md` §2), in key order. A row is served while the slot's
 * module is present and every kind it holds is a slot kind (otherwise it is
 * `no-longer-accepted` and ignored whole); a position the form cannot honour
 * is dropped (`position-fallback`), and an anchor wins over a section.
 */
function formSlots(set: SealedFieldSet, form: SealedForm, isPresent: (moduleId: string) => boolean, rows: readonly FormLayoutOverrideRow[]): EffectiveSlotOverride[] {
  const slots: EffectiveSlotOverride[] = [];
  for (const row of [...rows].filter((r) => r.formId === form.id).sort((a, b) => byCodePoint(a.fieldKey, b.fieldKey))) {
    const named = rowKeyOn(set, form, row.fieldKey);
    if (named.kind !== 'slot' || !isPresent(named.moduleId)) continue;
    const kinds = operatorKindsOf(row);
    if (kinds.some((kind) => !(SLOT_OPERATOR_KINDS as readonly OperatorKind[]).includes(kind))) continue;
    const position = honouredPosition(set, form, row);
    slots.push({
      key: row.fieldKey,
      ...(row.labels === null ? {} : { label: { source: 'operator', text: { ...row.labels } } }),
      ...(row.helps === null ? {} : { help: { source: 'operator', text: { ...row.helps } } }),
      ...(position === undefined || position === null ? {} : { position: { ...position } }),
      hidden: row.hidden,
      operatorKinds: kinds,
    });
  }
  return slots;
}

/**
 * The family members of a served form that something sets a kind on
 * (D-300.83, `field-overrides.md` §2), in key order: a present code override
 * acting on this form — a presentation kind with this form among its `forms`,
 * a server kind everywhere — or an operator row in force (`rowInForce`,
 * against the family's `accepts`; a row hiding or locking a member is never in
 * force, since a member is neither hidden nor read-only). Only members of a
 * family the form shows. The server does not know which members exist, so it
 * serves no `section` and no `order`: the consumer lays out the live ones with
 * `applyFieldMoves` (D-300.85). The position in force is the operator's when
 * its row names a sibling, sorting as `custom_fields`, else the code
 * override's, with its module.
 */
function formMembers(
  set: SealedFieldSet,
  form: SealedForm,
  isPresent: (moduleId: string) => boolean,
  rows: readonly FormLayoutOverrideRow[],
): EffectiveMember[] {
  const present = set.overrides.filter((sealed) => isPresent(sealed.moduleId) && familyOf(set, form, sealed.fieldKey) !== null);
  const operator = new Map<string, { row: FormLayoutOverrideRow; kinds: OperatorKind[] }>();
  for (const row of rows) {
    if (row.formId !== form.id || familyOf(set, form, row.fieldKey) === null || row.hidden || row.readOnly) continue;
    const inForce = rowInForce(row, set, form, row.fieldKey, isPresent);
    if (inForce !== null) operator.set(row.fieldKey, inForce);
  }
  const keys = new Set<string>(operator.keys());
  for (const sealed of present) {
    if (sealed.kinds.some((kind) => SERVER_KINDS.has(kind) || sealed.forms.includes(form.id))) keys.add(sealed.fieldKey);
  }

  return [...keys].sort(byCodePoint).map((key): EffectiveMember => {
    const overrides = present.filter((sealed) => sealed.fieldKey === key && sealed.forms.includes(form.id));
    const pick = (kind: FieldOverrideKind) => overrides.find((sealed) => sealed.kinds.includes(kind));
    const inForce = operator.get(key);
    const opText = (kind: OperatorKind, value: Readonly<Record<string, string>> | null | undefined): EffectiveText | undefined =>
      inForce !== undefined && inForce.kinds.includes(kind) && value ? { source: 'operator', text: { ...value } } : undefined;
    const label = opText('label', inForce?.row.labels) ?? text(pick('label'), 'labelKey');
    const help = opText('help', inForce?.row.helps) ?? text(pick('help'), 'helpKey');

    let position: EffectiveMember['position'];
    const honoured = inForce === undefined ? undefined : honouredPosition(set, form, inForce.row);
    if (honoured !== undefined && honoured !== null && !('section' in honoured)) {
      position = { module: OPERATOR_LAYER_MODULE, ...honoured };
    } else {
      const code = pick('position')?.override;
      const anchor = code?.position;
      if (code !== undefined && anchor?.before !== undefined) position = { module: pick('position')!.moduleId, before: anchor.before };
      else if (code !== undefined && anchor?.after !== undefined) position = { module: pick('position')!.moduleId, after: anchor.after };
    }

    const by = new Map<string, { origin: SealedOverride['origin']; kinds: Set<FieldOverrideKind> }>();
    for (const sealed of present.filter((s) => s.fieldKey === key)) {
      const kinds = sealed.kinds.filter((kind) => SERVER_KINDS.has(kind) || sealed.forms.includes(form.id));
      if (kinds.length === 0) continue;
      const entry = by.get(sealed.moduleId) ?? { origin: sealed.origin, kinds: new Set<FieldOverrideKind>() };
      for (const kind of kinds) entry.kinds.add(kind);
      by.set(sealed.moduleId, entry);
    }
    // WP-P7b (D-300.88): the merged conjunction of the member's present tightenings, as a
    // declared key's; a family accepts `validation` alone of the server kinds.
    const { validation } = effectiveValidation(set, key, isPresent);
    return {
      key,
      family: familyOf(set, form, key)!,
      ...(label === undefined ? {} : { label }),
      ...(help === undefined ? {} : { help }),
      ...(position === undefined ? {} : { position }),
      ...(validation === undefined ? {} : { validation }),
      overriddenBy: [...by]
        .sort(([a], [b]) => byCodePoint(a, b))
        .map(([module, entry]) => ({ module, origin: entry.origin, kinds: [...entry.kinds].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)) })),
      operatorKinds: inForce === undefined ? [] : [...inForce.kinds],
    };
  });
}

/**
 * The response for one presence snapshot and one set of operator rows. A form
 * is served while its field set's owner and its declaring module are both
 * present (FR-052, FR-098); a row on any other form is ignored and kept.
 */
export function computeEffectiveForms(
  sealed: SealedForms,
  isPresent: (moduleId: string) => boolean,
  operatorRows: readonly FormLayoutOverrideRow[],
): EffectiveFormsResponse {
  const rows = new Map(operatorRows.map((row) => [`${row.formId}\0${row.fieldKey}`, row]));
  const forms: EffectiveFormsResponse['forms'] = [];
  for (const form of sealed.forms) {
    const set = sealed.fieldSets.get(form.fieldSet)!;
    if (!isPresent(set.ownerModuleId) || !isPresent(form.moduleId)) continue;
    const slots = formSlots(set, form, isPresent, operatorRows);
    const members = formMembers(set, form, isPresent, operatorRows);
    // R-13 / R-14 (#2098): who the admin kit may apply a behaviour of, besides
    // the owner and a module's own slots — present modules only.
    const behaviourModules = set.behaviourModules.filter(isPresent);
    // Issue #2099 (D-300.91): the codes the slot modules' `fieldSlotHook`s
    // enforce, the one source the admin renders a slot read-only from; an off
    // module's are not served. Sealed in (module id, key) order.
    const slotPermissions = (sealed.slotWritePermissions.get(set.id) ?? [])
      .filter((entry) => isPresent(entry.moduleId))
      .map((entry) => ({ key: `${entry.moduleId}.${entry.key}`, writePermission: entry.writePermission }));
    forms.push({
      id: form.id,
      fieldSet: form.fieldSet,
      fields: formFields(set, form, isPresent, rows),
      ...(slots.length === 0 ? {} : { slots }),
      // Absent when none, so a response with no member override is byte-identical and keeps its ETag.
      ...(members.length === 0 ? {} : { members }),
      ...(behaviourModules.length === 0 ? {} : { behaviourModules }),
      ...(slotPermissions.length === 0 ? {} : { slotPermissions }),
    });
  }
  const fieldSets = fieldSetRules(sealed, isPresent);
  return { forms, ...(fieldSets.length === 0 ? {} : { fieldSets }) };
}

/**
 * The server-enforced kinds per field set (issue #2115, D-300.90,
 * `field-overrides.md` §2), for a surface that edits a set's core keys without
 * being a declared form. A set is served while its owner is present — no form
 * need be — and lists each core key on which a server kind is in force, with
 * the values `formFields` serves for the same key. The operator layer sets no
 * server kind (D-300.6), so it is not read; slot keys carry no rule here.
 * Sets in id order, keys in code-point order; an empty set has no entry.
 */
function fieldSetRules(sealed: SealedForms, isPresent: (moduleId: string) => boolean): EffectiveFieldSetRules[] {
  const out: EffectiveFieldSetRules[] = [];
  for (const set of [...sealed.fieldSets.values()].sort((a, b) => byCodePoint(a.id, b.id))) {
    if (!isPresent(set.ownerModuleId)) continue;
    const keys = [...new Set([...set.rules.keys(), ...set.ownerWritePermissions.keys()])]
      .filter((key) => set.field(key) !== undefined)
      .sort(byCodePoint);
    const present = set.overrides.filter((sealedOverride) => isPresent(sealedOverride.moduleId));
    const fields: EffectiveFieldRule[] = [];
    for (const key of keys) {
      const rule = effectiveValidation(set, key, isPresent);
      if (rule.validation === undefined && rule.requiredWhenConditions === undefined && rule.writePermission === undefined) continue;
      const by = new Map<string, { origin: SealedOverride['origin']; kinds: Set<FieldOverrideKind> }>();
      for (const sealedOverride of present.filter((s) => s.fieldKey === key)) {
        const kinds = sealedOverride.kinds.filter((kind) => SERVER_KINDS.has(kind));
        if (kinds.length === 0) continue;
        const entry = by.get(sealedOverride.moduleId) ?? { origin: sealedOverride.origin, kinds: new Set<FieldOverrideKind>() };
        for (const kind of kinds) entry.kinds.add(kind);
        by.set(sealedOverride.moduleId, entry);
      }
      fields.push({
        key,
        ...rule,
        overriddenBy: [...by]
          .sort(([a], [b]) => byCodePoint(a, b))
          .map(([module, entry]) => ({ module, origin: entry.origin, kinds: [...entry.kinds].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)) })),
      });
    }
    if (fields.length > 0) out.push({ id: set.id, fields });
  }
  return out;
}
