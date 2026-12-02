import { OPERATOR_KINDS, moduleIdRe, slotFieldKeyRe, type FieldDeclaration, type FormLayoutOverrideRow, type OperatorKind } from '@endora-commerce/contracts';
import type { SealedFieldSet, SealedForm } from './seal.js';

/**
 * What the effective forms and the operator screen both need to know about a
 * stored operator row (`specs/193-admin-form-extensions/`
 * `contracts/operator-form-layout.md` §2 – §3, `field-overrides.md` §2): which
 * kinds it sets, what its key names on a form, and which part of its position
 * the form can honour. One reading, so the screen's `position-fallback` notice
 * and the effective forms' dropped position cannot disagree.
 */

/** `<moduleId>.<localKey>`, the wire key of a slot field (FR-010). */
const SLOT_KEY_RE = new RegExp(`^(${moduleIdRe.source.slice(1, -1)})\\.(${slotFieldKeyRe.source.slice(1, -1)})$`, 'u');

/** The operator kinds a stored row sets, in `OPERATOR_KINDS` order. */
export function operatorKindsOf(row: FormLayoutOverrideRow): OperatorKind[] {
  const set: OperatorKind[] = [];
  if (row.labels !== null) set.push('label');
  if (row.helps !== null) set.push('help');
  if (row.placeholders !== null) set.push('placeholder');
  if (row.section !== null || row.before !== null || row.after !== null) set.push('position');
  if (row.hidden) set.push('hidden');
  if (row.readOnly) set.push('readOnly');
  return OPERATOR_KINDS.filter((kind) => set.includes(kind));
}

/** Every key a form shows, in section order. */
export function formKeysOf(form: SealedForm): string[] {
  return form.sections.flatMap((section) => [...section.keys]);
}

export type RowKey =
  /** A live key the form shows, or a member of a family it shows. */
  | { readonly kind: 'core'; readonly field: FieldDeclaration; readonly section: string }
  /** The shape of a slot's wire key; whether the module is composed or present is the caller's question. */
  | { readonly kind: 'slot'; readonly moduleId: string }
  /** Anything else: an alias, a removed key, a key of the set this form does not show. */
  | { readonly kind: 'none' };

/** What `key` names on `form`. A core key or family member always wins over the slot shape. */
export function rowKeyOn(set: SealedFieldSet, form: SealedForm, key: string): RowKey {
  const field = set.field(key);
  if (field !== undefined) {
    const family = field.key.endsWith('.*') ? field.key.slice(0, -1) : null;
    const live = field.key === key || (family !== null && key.startsWith(family));
    if (!live) return { kind: 'none' };
    const section = form.sections.find((s) => s.keys.includes(field.key))?.key;
    return section === undefined ? { kind: 'none' } : { kind: 'core', field, section };
  }
  const slot = SLOT_KEY_RE.exec(key);
  return slot === null ? { kind: 'none' } : { kind: 'slot', moduleId: slot[1]! };
}

/**
 * The family `key` is a member of on `form` (`attributeValues.color` →
 * `attributeValues.*`), or `null`: a declared key, a family's own key, a
 * member of a family the form does not show, or anything else.
 */
export function familyOf(set: SealedFieldSet, form: SealedForm, key: string): string | null {
  const field = set.field(key);
  if (field === undefined || field.key === key || !field.key.endsWith('.*') || !key.startsWith(field.key.slice(0, -1))) return null;
  return formKeysOf(form).includes(field.key) ? field.key : null;
}

/** The part of a position the form can honour: an anchor wins over a section (D-300.17). */
export type HonouredPosition = { readonly before: string } | { readonly after: string } | { readonly section: string };

/**
 * The position of `row` that `form` can honour, or `null` when it sets one the
 * form cannot (`position-fallback`), and `undefined` when it sets none.
 *
 * - A family member's row (D-300.85) is honoured only `before` or `after`
 *   another member of the same family; a section, a declared key, another
 *   family's member or the member itself cannot be. Whether that sibling
 *   exists is not known here: members are data.
 * - Any other row is honoured on a key the form shows, other than its own —
 *   and a slot's row on a member of a family the form shows too (D-300.85) —
 *   or on a section the form declares. A declared key's anchor on a member is
 *   not honoured.
 */
export function honouredPosition(set: SealedFieldSet, form: SealedForm, row: FormLayoutOverrideRow): HonouredPosition | null | undefined {
  const anchor = row.before ?? row.after;
  const family = familyOf(set, form, row.fieldKey);
  if (family !== null) {
    if (row.section !== null) return null;
    if (anchor === null) return undefined;
    if (anchor === row.fieldKey || familyOf(set, form, anchor) !== family) return null;
  } else if (anchor !== null) {
    const slot = rowKeyOn(set, form, row.fieldKey).kind === 'slot';
    const shown = formKeysOf(form).includes(anchor) || (slot && familyOf(set, form, anchor) !== null);
    if (!shown || anchor === row.fieldKey) return null;
  } else if (row.section !== null) {
    return form.sections.some((section) => section.key === row.section) ? { section: row.section } : null;
  } else {
    return undefined;
  }
  return row.before !== null ? { before: row.before } : { after: row.after! };
}

/**
 * Core requires the field, or a present module tightens it to required — on a
 * create form only (D-300.12). Asked at write time and at read time: a module
 * switched on after an operator hid the field must not make every create fail.
 */
export function requiredOnCreate(set: SealedFieldSet, form: SealedForm, key: string, field: FieldDeclaration, isPresent: (moduleId: string) => boolean): boolean {
  if (form.mode !== 'create') return false;
  if (field.required) return true;
  return (set.rules.get(key) ?? []).some((rule) => rule.validation?.required === true && rule.requires.every(isPresent));
}
