import {
  FORM_LAYOUT_TEXT_LIMITS,
  OPERATOR_KINDS,
  SLOT_OPERATOR_KINDS,
  SUPPORTED_LANGUAGES,
  type EffectiveText,
  type FieldDeclaration,
  type FieldOverrideKind,
  type FormLayoutDetail,
  type FormLayoutFieldInput,
  type FormLayoutListResponse,
  type FormLayoutLockReason,
  type FormLayoutOverrideInvalidDetail,
  type FormLayoutOverrideRow,
  type FormLayoutOverrideRowDto,
  type OperatorKind,
} from '@endora-commerce/contracts';
import { formKeysOf, honouredPosition, operatorKindsOf, rowKeyOn } from './layout-rows.js';
import { byCodePoint } from './rules.js';
import type { SealedFieldSet, SealedForm, SealedForms, SealedOverride } from './seal.js';

/**
 * The operator layer as the operator screen and its Commands see it
 * (`specs/193-admin-form-extensions/` FR-091 – FR-094, FR-098, FR-099,
 * D-300.12, D-300.17; `contracts/operator-form-layout.md` §2 – §3). Pure, over
 * the sealed model, a presence predicate and the stored rows:
 *
 * - {@link validateOperatorLayout} is what `custom_fields.form_layout.set`
 *   refuses with `422 FORM_LAYOUT_OVERRIDE_INVALID`;
 * - {@link operatorLayoutForms} and {@link operatorLayoutDetail} are the
 *   screen's list and detail;
 * - {@link operatorLayoutRekeys} is what the boot `rekey` rewrites.
 *
 * The rules are the composition's, applied to one operator batch: what a field
 * accepts, a required field is never hidden, and nothing effectively required
 * on a create form is hidden or read-only — with no exemption, because the
 * operator layer cannot see a derivation that would fill it (D-300.12). A slot
 * key is checked for its shape and its module only: the server does not know
 * which slots exist, and a slot value is never required (D-300.17).
 */

const SERVER_KINDS: ReadonlySet<FieldOverrideKind> = new Set(['validation', 'requiredWhen', 'writePermission']);
const KIND_ORDER: readonly FieldOverrideKind[] = [
  'label', 'help', 'placeholder', 'position', 'default', 'readOnly', 'hidden', 'control', 'behaviour', 'visibleWhen', 'validation', 'requiredWhen', 'writePermission',
];
const TEXT_KINDS = [
  { kind: 'label', input: 'labels' },
  { kind: 'help', input: 'helps' },
  { kind: 'placeholder', input: 'placeholders' },
] as const;
const SLOT_KINDS: readonly OperatorKind[] = SLOT_OPERATOR_KINDS;

/** Both the field set's owner and the module rendering the form are present (FR-098). */
function formPresent(set: SealedFieldSet, form: SealedForm, isPresent: (moduleId: string) => boolean): boolean {
  return isPresent(set.ownerModuleId) && isPresent(form.moduleId);
}

/** Core requires it, or a present module tightens it to required — on a create form only (D-300.12). */
function requiredOnCreate(set: SealedFieldSet, form: SealedForm, key: string, field: FieldDeclaration, isPresent: (moduleId: string) => boolean): boolean {
  if (form.mode !== 'create') return false;
  if (field.required) return true;
  return (set.rules.get(key) ?? []).some((rule) => rule.validation?.required === true && rule.requires.every(isPresent));
}

/** The present code overrides of `key` that act on `form`: presentation kinds on it, server kinds everywhere. */
function codeLayers(set: SealedFieldSet, form: SealedForm, key: string, isPresent: (moduleId: string) => boolean): { sealed: SealedOverride; kinds: FieldOverrideKind[] }[] {
  return set.overrides
    .filter((sealed) => sealed.fieldKey === key && isPresent(sealed.moduleId))
    .map((sealed) => ({ sealed, kinds: sealed.kinds.filter((kind) => SERVER_KINDS.has(kind) || sealed.forms.includes(form.id)) }))
    .filter((layer) => layer.kinds.length > 0);
}

function toWire(row: FormLayoutOverrideRow): FormLayoutOverrideRowDto {
  return {
    id: row.id,
    formId: row.formId,
    fieldKey: row.fieldKey,
    labels: row.labels === null ? null : { ...row.labels },
    helps: row.helps === null ? null : { ...row.helps },
    placeholders: row.placeholders === null ? null : { ...row.placeholders },
    section: row.section,
    before: row.before,
    after: row.after,
    hidden: row.hidden,
    readOnly: row.readOnly,
    version: row.version,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Validation — `custom_fields.form_layout.set`
// ---------------------------------------------------------------------------

/** The operator kinds one input field sets. */
function inputKinds(input: FormLayoutFieldInput): OperatorKind[] {
  const set: OperatorKind[] = [];
  if (input.labels !== undefined) set.push('label');
  if (input.helps !== undefined) set.push('help');
  if (input.placeholders !== undefined) set.push('placeholder');
  if (input.position !== undefined) set.push('position');
  if (input.hidden === true) set.push('hidden');
  if (input.readOnly === true) set.push('readOnly');
  return OPERATOR_KINDS.filter((kind) => set.includes(kind));
}

/**
 * The refusals of one batch on one form, in field and kind order; empty when
 * the batch is admissible. `path` is `fields.<i>.<kind>`, or `fields.<i>.key`
 * for a key the form does not have, or `formId` for an undeclared form.
 */
export function validateOperatorLayout(
  sealed: SealedForms,
  isPresent: (moduleId: string) => boolean,
  formId: string,
  fields: readonly FormLayoutFieldInput[],
): FormLayoutOverrideInvalidDetail[] {
  const form = sealed.forms.find((candidate) => candidate.id === formId);
  if (form === undefined) return [{ path: 'formId', code: 'unknown-form' }];
  const set = sealed.fieldSets.get(form.fieldSet)!;
  const keys = formKeysOf(form);
  const details: FormLayoutOverrideInvalidDetail[] = [];

  fields.forEach((input, index) => {
    const at = (kind: string) => `fields.${String(index)}.${kind}`;
    const named = rowKeyOn(set, form, input.key);
    if (named.kind === 'none' || (named.kind === 'slot' && !sealed.modules.has(named.moduleId))) {
      details.push({ path: at('key'), code: 'unknown-field' });
      return;
    }
    const kinds = inputKinds(input);
    const accepts: readonly OperatorKind[] = named.kind === 'core' ? OPERATOR_KINDS.filter((kind) => named.field.accepts.includes(kind)) : SLOT_KINDS;
    const refused = new Set<OperatorKind>();
    for (const kind of kinds) {
      // A required field never accepts `hidden` (contracts refuse the declaration); say why.
      if (kind === 'hidden' && named.kind === 'core' && named.field.required) {
        details.push({ path: at(kind), code: 'hidden-required-field' });
        refused.add(kind);
      } else if (!accepts.includes(kind)) {
        details.push({ path: at(kind), code: 'override-not-accepted' });
        refused.add(kind);
      }
    }

    // Required-ness (FR-091, D-300.12). A slot value is never required (D-300.17).
    if (named.kind === 'core') {
      for (const kind of ['hidden', 'readOnly'] as const) {
        if (!kinds.includes(kind) || refused.has(kind)) continue;
        if (requiredOnCreate(set, form, input.key, named.field, isPresent)) details.push({ path: at(kind), code: 'required-not-fillable' });
      }
    }

    // Texts (FR-092): every supported language, each within its budget.
    for (const { kind, input: property } of TEXT_KINDS) {
      const text = input[property];
      if (text === undefined || refused.has(kind)) continue;
      const missing = SUPPORTED_LANGUAGES.some((language) => (text[language] ?? '').trim().length === 0);
      if (missing) details.push({ path: at(kind), code: 'language-missing' });
      else if (SUPPORTED_LANGUAGES.some((language) => [...text[language]!].length > FORM_LAYOUT_TEXT_LIMITS[kind])) details.push({ path: at(kind), code: 'too-long' });
    }

    // Position: an anchor on a core key the form shows, else a declared section.
    if (input.position !== undefined && !refused.has('position')) {
      const anchor = input.position.before ?? input.position.after;
      if (anchor !== undefined) {
        if (!keys.includes(anchor) || anchor === input.key) details.push({ path: at('position'), code: 'unknown-field' });
      } else if (input.position.section !== undefined && !form.sections.some((section) => section.key === input.position!.section)) {
        details.push({ path: at('position'), code: 'unknown-section' });
      }
    }
  });
  return details;
}

// ---------------------------------------------------------------------------
// The screen — list and detail
// ---------------------------------------------------------------------------

export function operatorLayoutForms(
  sealed: SealedForms,
  isPresent: (moduleId: string) => boolean,
  rows: readonly FormLayoutOverrideRow[],
): FormLayoutListResponse {
  return {
    forms: sealed.forms.map((form) => ({
      id: form.id,
      fieldSet: form.fieldSet,
      ownerPresent: formPresent(sealed.fieldSets.get(form.fieldSet)!, form, isPresent),
      overrideCount: rows.filter((row) => row.formId === form.id).length,
    })),
  };
}

type DetailField = FormLayoutDetail['fields'][number];
type CodeValues = DetailField['code'][number]['values'];

function codeValues(sealed: SealedOverride, kinds: readonly FieldOverrideKind[]): CodeValues {
  const { override } = sealed;
  const text = (key: string | undefined): EffectiveText | undefined => (key === undefined ? undefined : { source: 'code', module: sealed.moduleId, key });
  const label = kinds.includes('label') ? text(override.labelKey) : undefined;
  const help = kinds.includes('help') ? text(override.helpKey) : undefined;
  const placeholder = kinds.includes('placeholder') ? text(override.placeholderKey) : undefined;
  return {
    ...(label === undefined ? {} : { label }),
    ...(help === undefined ? {} : { help }),
    ...(placeholder === undefined ? {} : { placeholder }),
    ...(kinds.includes('position') && override.position !== undefined ? { position: { ...override.position } } : {}),
    ...(kinds.includes('hidden') && override.hidden === true ? { hidden: true as const } : {}),
    ...(kinds.includes('readOnly') && override.readOnly === true ? { readOnly: true as const } : {}),
  };
}

function coreField(
  set: SealedFieldSet,
  form: SealedForm,
  key: string,
  field: FieldDeclaration,
  section: string,
  row: FormLayoutOverrideRow | undefined,
  present: boolean,
  isPresent: (moduleId: string) => boolean,
): DetailField {
  const accepts = OPERATOR_KINDS.filter((kind) => field.accepts.includes(kind));
  const layers = codeLayers(set, form, key, isPresent);
  const codeHides = layers.some((layer) => layer.kinds.includes('hidden') && layer.sealed.override.hidden === true);
  const codeReadOnly = layers.some((layer) => layer.kinds.includes('readOnly') && layer.sealed.override.readOnly === true);
  const required = requiredOnCreate(set, form, key, field, isPresent);
  const locks: { kind: OperatorKind; reason: FormLayoutLockReason }[] = [];
  for (const kind of OPERATOR_KINDS) {
    let reason: FormLayoutLockReason | null = null;
    if (kind === 'hidden' && field.required) reason = 'required';
    else if (!accepts.includes(kind)) reason = 'not-accepted';
    else if ((kind === 'hidden' || kind === 'readOnly') && required) reason = 'not-fillable';
    else if (kind === 'hidden' && codeHides) reason = 'code-hidden';
    else if (kind === 'readOnly' && codeReadOnly) reason = 'code-read-only';
    if (reason !== null) locks.push({ kind, reason });
  }
  let status: DetailField['status'] = present ? 'active' : 'owner-absent';
  if (present && row !== undefined) {
    const kinds = operatorKindsOf(row);
    if (kinds.some((kind) => !accepts.includes(kind)) || (row.hidden && field.required)) status = 'no-longer-accepted';
  }
  return {
    key,
    core: { section, required: field.required },
    code: layers.map(({ sealed, kinds }) => ({
      module: sealed.moduleId,
      origin: sealed.origin,
      kinds: [...kinds].sort((a, b) => KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b)),
      values: codeValues(sealed, kinds),
    })),
    operator: row === undefined ? null : toWire(row),
    accepts,
    locks,
    status,
    notices: row !== undefined && honouredPosition(form, row) === null ? ['position-fallback'] : [],
  };
}

/**
 * One form, for the operator screen; `undefined` for a form nobody declares.
 * Core fields in declared order, then rows on family members, then rows on a
 * key the form no longer has (`orphaned`); slot rows apart, in key order.
 */
export function operatorLayoutDetail(
  sealed: SealedForms,
  isPresent: (moduleId: string) => boolean,
  formId: string,
  rows: readonly FormLayoutOverrideRow[],
): FormLayoutDetail | undefined {
  const form = sealed.forms.find((candidate) => candidate.id === formId);
  if (form === undefined) return undefined;
  const set = sealed.fieldSets.get(form.fieldSet)!;
  const present = formPresent(set, form, isPresent);
  const onForm = [...rows].filter((row) => row.formId === form.id).sort((a, b) => byCodePoint(a.fieldKey, b.fieldKey));
  const byKey = new Map(onForm.map((row) => [row.fieldKey, row]));

  const fields: DetailField[] = [];
  for (const section of form.sections) {
    for (const key of section.keys) fields.push(coreField(set, form, key, set.field(key)!, section.key, byKey.get(key), present, isPresent));
  }
  const declared = new Set(formKeysOf(form));
  const members: DetailField[] = [];
  const orphaned: DetailField[] = [];
  const slots: FormLayoutDetail['slots'] = [];
  for (const row of onForm) {
    if (declared.has(row.fieldKey)) continue;
    const named = rowKeyOn(set, form, row.fieldKey);
    if (named.kind === 'core') {
      members.push(coreField(set, form, row.fieldKey, named.field, named.section, row, present, isPresent));
    } else if (named.kind === 'slot' && sealed.modules.has(named.moduleId)) {
      const kinds = operatorKindsOf(row);
      const status = !present || !isPresent(named.moduleId) ? 'owner-absent' : kinds.some((kind) => !SLOT_KINDS.includes(kind)) ? 'no-longer-accepted' : 'active';
      slots.push({
        key: row.fieldKey,
        operator: toWire(row),
        accepts: [...SLOT_OPERATOR_KINDS],
        status,
        notices: honouredPosition(form, row) === null ? ['position-fallback'] : [],
      });
    } else {
      orphaned.push({ key: row.fieldKey, core: null, code: [], operator: toWire(row), accepts: [], locks: [], status: 'orphaned', notices: [] });
    }
  }
  return {
    id: form.id,
    fieldSet: form.fieldSet,
    mode: form.mode,
    ownerPresent: present,
    sections: form.sections.map((section) => ({ key: section.key, keys: [...section.keys] })),
    fields: [...fields, ...members, ...orphaned],
    slots,
  };
}

// ---------------------------------------------------------------------------
// Renamed keys — the boot `rekey` (FR-099)
// ---------------------------------------------------------------------------

/** One row the boot `custom_fields.form_layout.rekey` rewrites from a deprecated alias to its live key. */
export interface FormLayoutRekey {
  readonly formId: string;
  readonly from: string;
  readonly to: string;
}

/**
 * Every row on a live alias of a declared form, in (form, key) order. A row
 * whose live key already has a row is left alone — that row wins, and the
 * alias row becomes `orphaned` once the alias is removed. Idempotent: rewritten
 * rows name live keys, which are never aliases.
 */
export function operatorLayoutRekeys(sealed: SealedForms, rows: readonly FormLayoutOverrideRow[]): FormLayoutRekey[] {
  const taken = new Set(rows.map((row) => `${row.formId}\0${row.fieldKey}`));
  const rekeys: FormLayoutRekey[] = [];
  const sorted = [...rows].sort((a, b) => byCodePoint(a.formId, b.formId) || byCodePoint(a.fieldKey, b.fieldKey));
  for (const row of sorted) {
    const form = sealed.forms.find((candidate) => candidate.id === row.formId);
    if (form === undefined) continue;
    const set = sealed.fieldSets.get(form.fieldSet)!;
    const live = set.set.fields.find((field) => (field.deprecatedAliases ?? []).some((alias) => alias.key === row.fieldKey));
    if (live === undefined || taken.has(`${row.formId}\0${live.key}`)) continue;
    taken.add(`${row.formId}\0${live.key}`);
    rekeys.push({ formId: row.formId, from: row.fieldKey, to: live.key });
  }
  return rekeys;
}
