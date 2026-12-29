/**
 * The declared form's layout on the admin's side (`specs/193-admin-form-extensions/`
 * `contracts/field-slots.md` §5, D-300.14).
 *
 * The algorithm has **one** implementation, the contracts' `formLayout`, and
 * this file only feeds it. `position` overrides — deployment code, a granted
 * package, the operator layer — were applied by the server
 * (`GET /api/v1/admin/effective-forms` runs `applyFieldMoves` per key, operator
 * over code) and arrive as each field's `section` and `order`. So the kit
 * hands `formLayout` the server's order and **no moves**: applying them here a
 * second time would move a key twice, and re-deriving them would be a second
 * copy of step 1 that the vectors could only hold where they look.
 */
import {
  pickOperatorText,
  applyFieldMoves,
  formLayout,
  formLayoutSlotTab,
  formTabLayout,
  type AdminFormDeclaration,
  type EffectiveFormsResponse,
  type EffectiveMember,
  type EffectiveSlotOverride,
  type EffectiveText,
  type FieldCondition,
  type FormLayoutItem,
  type FormLayoutSection,
  type FormLayoutMove,
  type FormLayoutSectionKeys,
  type FormLayoutSlot,
} from '@endora-commerce/contracts';

/** One form of the effective-forms response. */
export type EffectiveForm = EffectiveFormsResponse['forms'][number];

/**
 * The form's sections with their core keys, in the server's order.
 *
 * Sections stay in **declared** order — a move changes a key's section, never
 * the sections' order. Each section holds the effective fields the server
 * placed in it, by `order`. A key the declaration shows but the response does
 * not carry (a version skew between the bundle and the server) keeps its
 * declared section, after the placed keys; a key the response carries but the
 * form does not declare is not this form's and is dropped. Without an
 * effective form — still loading, failed, or not served — the declaration is
 * the layout: overrides are presentation, and the server enforces its rules
 * whatever the form showed (FR-062).
 */
export function declaredFormSections(
  form: Pick<AdminFormDeclaration, 'sections'>,
  effective: EffectiveForm | undefined,
): FormLayoutSectionKeys[] {
  if (effective === undefined) return form.sections.map((section) => ({ key: section.key, keys: [...section.keys] }));
  const declared = new Map<string, string>();
  for (const section of form.sections) for (const key of section.keys) declared.set(key, section.key);
  const sectionKeys = new Set(form.sections.map((section) => section.key));
  const placed = new Set<string>();
  const bySection = new Map<string, { key: string; order: number }[]>();
  for (const field of effective.fields) {
    if (!declared.has(field.key)) continue;
    // A section the form does not declare cannot be rendered: keep the declared one.
    const section = sectionKeys.has(field.section) ? field.section : declared.get(field.key)!;
    bySection.set(section, [...(bySection.get(section) ?? []), { key: field.key, order: field.order }]);
    placed.add(field.key);
  }
  return form.sections.map((section) => ({
    key: section.key,
    keys: [
      ...(bySection.get(section.key) ?? []).sort((a, b) => a.order - b.order).map((entry) => entry.key),
      ...section.keys.filter((key) => !placed.has(key)),
    ],
  }));
}

export interface DeclaredFormLayoutInput {
  readonly form: Pick<AdminFormDeclaration, 'sections'>;
  readonly effective: EffectiveForm | undefined;
  /** The present, permitted slots of this form (`<moduleId>.<key>` on the wire). */
  readonly slots: readonly FormLayoutSlot[];
  /** Core values and slot values (`<moduleId>.<key>`), which every condition reads. */
  readonly values: Readonly<Record<string, unknown>>;
}

/**
 * A slot's anchor after the operator row the effective form serves for it
 * (D-300.17): `before` or `after` k is `{ field: k, position }` — it wins over
 * a section, whose key the anchor implies — and a section alone is
 * `{ section, position: 'end' }`. The server already dropped a position the
 * form cannot honour (`position-fallback`), so what arrives is applied as is.
 */
function operatorAnchor(position: EffectiveSlotOverride['position']): FormLayoutSlot['anchor'] | null {
  if (position === undefined) return null;
  if (position.before !== undefined) return { field: position.before, position: 'before' };
  if (position.after !== undefined) return { field: position.after, position: 'after' };
  if (position.section !== undefined) return { section: position.section, position: 'end' };
  return null;
}

/**
 * `formLayout` over the server's order: hidden keys and `visibleWhen` from the
 * effective form, the slots as given, no moves (D-300.14). The operator rows on
 * slot keys (`forms[].slots`, D-300.17) apply here: a hidden one goes into
 * `hidden` by its wire key, so its own module's slots anchored on it keep their
 * place, and a position becomes the slot's anchor, its `weight` kept. An entry
 * for a slot not in `slots` is ignored.
 *
 * A slot on a contributed record tab (`specs/197-universal-record-tabs/`
 * FR-050) keeps its tab: an operator position names a section or a core key,
 * which would take it off the tab, and positions apply within the tab only
 * (193 FR-128). Such a slot is laid out by {@link declaredFormTabs}.
 */
export function declaredFormLayout(input: DeclaredFormLayoutInput): FormLayoutSection[] {
  const hidden: string[] = [];
  const visibleWhen: Record<string, FieldCondition> = {};
  for (const field of input.effective?.fields ?? []) {
    if (field.hidden) hidden.push(field.key);
    if (field.visibleWhen !== undefined) visibleWhen[field.key] = field.visibleWhen;
  }
  const operatorSlots = new Map((input.effective?.slots ?? []).map((slot) => [slot.key, slot]));
  const slots = input.slots.map((slot): FormLayoutSlot => {
    const wire = `${slot.moduleId}.${slot.key}`;
    const row = operatorSlots.get(wire);
    if (row === undefined) return slot;
    if (row.hidden) hidden.push(wire);
    if (formLayoutSlotTab(wire, input.slots) !== null) return slot;
    const anchor = operatorAnchor(row.position);
    return anchor === null ? slot : { ...slot, anchor };
  });
  return formLayout({
    sections: declaredFormSections(input.form, input.effective),
    hidden,
    visibleWhen,
    slots,
    values: input.values,
  });
}

/**
 * The slot fields of each contributed record tab the slots are anchored to
 * (`specs/197-universal-record-tabs/` FR-050, data-model §4), by tab id, each
 * laid out by the contracts' `formTabLayout` (D-300.14): the operator rows that
 * hide a slot apply, and `visibleWhen` reads `values`. An operator position
 * does not: a tab holds slots only, and its order is the slots' own.
 */
export function declaredFormTabs(input: Pick<DeclaredFormLayoutInput, 'effective' | 'slots' | 'values'>): ReadonlyMap<string, readonly FormLayoutItem[]> {
  const hidden = (input.effective?.slots ?? []).filter((row) => row.hidden).map((row) => row.key);
  const tabs = [...new Set(input.slots.flatMap((slot) => ('tab' in slot.anchor ? [slot.anchor.tab] : [])))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return new Map(tabs.map((tab) => [tab, formTabLayout({ tab, slots: input.slots, hidden, values: input.values })]));
}

/**
 * An effective label, help or placeholder in the reader's language: a code
 * layer's bundle key through `t`, an operator's text by `pickOperatorText`'s
 * order — the reader's language, else English, which every operator text has
 * (FR-092, issue #2599) — and `undefined` when there is none, so the host's own
 * text applies.
 */
export function effectiveTextOf(
  text: EffectiveText | undefined,
  t: (module: string, key: string) => string,
  language: string,
): string | undefined {
  if (text === undefined) return undefined;
  if (text.source === 'code') return t(text.module, text.key);
  return pickOperatorText(text.text, language, null) || undefined;
}

export interface DeclaredFamilyMembersInput {
  readonly effective: EffectiveForm | undefined;
  /** The family's own key, as the form shows it (`attributeValues.*`). */
  readonly family: string;
  /** The live members the host renders, as full keys, in the host's base order. */
  readonly live: readonly string[];
}

export interface DeclaredFamilyMembers {
  /** The live members, after the served positions. */
  readonly keys: readonly string[];
  /** The served entry of each live member that has one. */
  readonly entries: ReadonlyMap<string, EffectiveMember>;
  /**
   * Every member key a served entry names, as its target or as its anchor,
   * that is not live, once each, in code-point order. The host decides whether
   * each one exists (D-300.86): one that does is dormant on this record, one
   * that does not is said in the host's notice (D-300.87).
   */
  readonly unresolved: readonly string[];
}

/**
 * The order of a family's live members (`specs/193-admin-form-extensions/`
 * D-300.85, `field-slots.md` §5). Members sit in no section: the host renders
 * the family as one item, and its members inside it. The server serves each
 * overridden member's position among its siblings (`forms[].members`), and
 * does not know which members exist, so this is where they are laid out — by
 * the contracts' one `applyFieldMoves` (D-300.14), over one section holding
 * `live` in the host's base order, with one move per served position. A move
 * whose member or anchor is not live is ignored there; this reports it.
 */
export function declaredFamilyMembers(input: DeclaredFamilyMembersInput): DeclaredFamilyMembers {
  const served = (input.effective?.members ?? []).filter((member) => member.family === input.family);
  if (served.length === 0) return { keys: [...input.live], entries: new Map(), unresolved: [] };
  const live = new Set(input.live);
  const moves: FormLayoutMove[] = [];
  const unresolved = new Set<string>();
  const entries = new Map<string, EffectiveMember>();
  for (const member of served) {
    if (live.has(member.key)) entries.set(member.key, member);
    else unresolved.add(member.key);
    const position = member.position;
    if (position === undefined) continue;
    const anchor = 'before' in position ? position.before : position.after;
    if (!live.has(anchor)) unresolved.add(anchor);
    moves.push({ moduleId: position.module, key: member.key, ...('before' in position ? { before: position.before } : { after: position.after }) });
  }
  const [laid] = applyFieldMoves([{ key: input.family, keys: input.live }], moves);
  return { keys: laid!.keys, entries, unresolved: [...unresolved].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) };
}
