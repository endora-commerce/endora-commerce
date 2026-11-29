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

/** The part of a position the form can honour: an anchor wins over a section (D-300.17). */
export type HonouredPosition = { readonly before: string } | { readonly after: string } | { readonly section: string };

/**
 * The position of `row` that `form` can honour, or `null` when it sets one the
 * form cannot (`position-fallback`: an anchor the form does not show, an
 * anchor on the row's own key, or an undeclared section), and `undefined`
 * when it sets none.
 */
export function honouredPosition(form: SealedForm, row: FormLayoutOverrideRow): HonouredPosition | null | undefined {
  if (row.before !== null) return formKeysOf(form).includes(row.before) && row.before !== row.fieldKey ? { before: row.before } : null;
  if (row.after !== null) return formKeysOf(form).includes(row.after) && row.after !== row.fieldKey ? { after: row.after } : null;
  if (row.section !== null) return form.sections.some((section) => section.key === row.section) ? { section: row.section } : null;
  return undefined;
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
