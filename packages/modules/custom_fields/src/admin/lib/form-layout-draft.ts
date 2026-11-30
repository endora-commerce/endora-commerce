import {
  FORM_LAYOUT_TEXT_LIMITS,
  SUPPORTED_LANGUAGES,
  applyFieldMoves,
  type EffectiveField,
  type EffectiveFormsResponse,
  type EffectiveSlotOverride,
  type EffectiveText,
  type FormLayoutDetail,
  type FormLayoutFieldInput,
  type FormLayoutMove,
  type FormLayoutOverrideCode,
  type FormLayoutOverrideInvalidDetail,
  type FormLayoutOverrideRowDto,
  type FormLayoutRowStatus,
  type FormLayoutSectionKeys,
  type OperatorKind,
} from '@endora-commerce/contracts';

/**
 * The operator form layout screen's pure half (`specs/193-admin-form-extensions/`
 * WP-L2, FR-090 – FR-100, `contracts/operator-form-layout.md` §2 – §3, §6).
 *
 * The screen edits a **draft**: one operator state per key — a core field, a
 * family member or a slot wire key `<moduleId>.<key>` — seeded from the rows
 * the detail carries. A Save sends each changed key as its row's **whole**
 * operator state (D-300.44): a kind the state leaves unset is cleared, and a
 * state that sets nothing deletes the row. Nothing here talks to the server.
 */

type Field = FormLayoutDetail['fields'][number];
type EffectiveForm = EffectiveFormsResponse['forms'][number];

/** The operator layer's module, which an operator move sorts as (R-24.6). */
const OPERATOR_LAYER_MODULE = 'custom_fields';

export type TextKind = 'label' | 'help' | 'placeholder';
type TextProperty = 'labels' | 'helps' | 'placeholders';

export const TEXT_KINDS: readonly { readonly kind: TextKind; readonly property: TextProperty }[] = [
  { kind: 'label', property: 'labels' },
  { kind: 'help', property: 'helps' },
  { kind: 'placeholder', property: 'placeholders' },
];

/** A `position`: a section, or a core key to sit before or after (at most one of the two). */
export interface OperatorPosition {
  readonly section?: string;
  readonly before?: string;
  readonly after?: string;
}

/**
 * One key's operator state as the screen edits it. Each text holds one input
 * per supported language, `''` where nothing is typed: a text with every input
 * empty is not set.
 */
export interface OperatorState {
  readonly labels: Readonly<Record<string, string>>;
  readonly helps: Readonly<Record<string, string>>;
  readonly placeholders: Readonly<Record<string, string>>;
  readonly position: OperatorPosition | null;
  readonly hidden: boolean;
  readonly readOnly: boolean;
}

export type LayoutDraft = Readonly<Record<string, OperatorState>>;

const emptyTexts = (): Record<string, string> => Object.fromEntries(SUPPORTED_LANGUAGES.map((language) => [language, '']));

export function emptyState(): OperatorState {
  return { labels: emptyTexts(), helps: emptyTexts(), placeholders: emptyTexts(), position: null, hidden: false, readOnly: false };
}

function textsOf(stored: Readonly<Record<string, string>> | null): Record<string, string> {
  return { ...emptyTexts(), ...(stored ?? {}) };
}

/** A stored row as a draft state; no row is the empty state. */
export function stateOf(row: FormLayoutOverrideRowDto | null): OperatorState {
  if (row === null) return emptyState();
  const position: OperatorPosition | null =
    row.before !== null
      ? { before: row.before }
      : row.after !== null
        ? { after: row.after }
        : row.section !== null
          ? { section: row.section }
          : null;
  return {
    labels: textsOf(row.labels),
    helps: textsOf(row.helps),
    placeholders: textsOf(row.placeholders),
    position,
    hidden: row.hidden,
    readOnly: row.readOnly,
  };
}

/** Every core field's state and every slot row's, from the detail. */
export function baselineOf(detail: FormLayoutDetail): LayoutDraft {
  const draft: Record<string, OperatorState> = {};
  for (const entry of detail.fields) draft[entry.key] = stateOf(entry.operator);
  for (const slot of detail.slots) draft[slot.key] = stateOf(slot.operator);
  return draft;
}

/** Whether any language of a text has something typed. */
export const textSet = (texts: Readonly<Record<string, string>>): boolean => Object.values(texts).some((text) => text.trim() !== '');

function samePosition(a: OperatorPosition | null, b: OperatorPosition | null): boolean {
  return (a?.section ?? null) === (b?.section ?? null) && (a?.before ?? null) === (b?.before ?? null) && (a?.after ?? null) === (b?.after ?? null);
}

function sameTexts(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => (a[key] ?? '').trim() === (b[key] ?? '').trim());
}

export function sameState(a: OperatorState, b: OperatorState): boolean {
  return (
    sameTexts(a.labels, b.labels) &&
    sameTexts(a.helps, b.helps) &&
    sameTexts(a.placeholders, b.placeholders) &&
    samePosition(a.position, b.position) &&
    a.hidden === b.hidden &&
    a.readOnly === b.readOnly
  );
}

/** The keys whose draft differs from what was read, in the detail's order, then any other. */
export function changedKeys(detail: FormLayoutDetail, baseline: LayoutDraft, draft: LayoutDraft): string[] {
  const order = [...detail.fields.map((entry) => entry.key), ...detail.slots.map((slot) => slot.key)];
  const others = Object.keys(draft)
    .filter((key) => !order.includes(key))
    .sort();
  return [...order, ...others].filter((key) => {
    const next = draft[key];
    return next !== undefined && !sameState(baseline[key] ?? emptyState(), next);
  });
}

/** The stored row of a key, for its version; `null` for none. */
function rowOf(detail: FormLayoutDetail, key: string): FormLayoutOverrideRowDto | null {
  return detail.fields.find((entry) => entry.key === key)?.operator ?? detail.slots.find((slot) => slot.key === key)?.operator ?? null;
}

/** One entry of a `set`: the key's whole state, trimmed, and the version read (`0`: no row yet). */
export function toInput(detail: FormLayoutDetail, key: string, state: OperatorState): FormLayoutFieldInput {
  const trimmed = (texts: Readonly<Record<string, string>>): Record<string, string> =>
    Object.fromEntries(Object.entries(texts).map(([language, text]) => [language, text.trim()]));
  const input: Record<string, unknown> = { key, version: rowOf(detail, key)?.version ?? 0 };
  for (const { property } of TEXT_KINDS) if (textSet(state[property])) input[property] = trimmed(state[property]);
  if (state.position !== null) input['position'] = { ...state.position };
  if (state.hidden) input['hidden'] = true;
  if (state.readOnly) input['readOnly'] = true;
  return input as FormLayoutFieldInput;
}

/** One kind cleared — the field returns to the deployment's value, or to core (FR-094). */
export function resetKind(state: OperatorState, kind: OperatorKind): OperatorState {
  switch (kind) {
    case 'label':
      return { ...state, labels: emptyTexts() };
    case 'help':
      return { ...state, helps: emptyTexts() };
    case 'placeholder':
      return { ...state, placeholders: emptyTexts() };
    case 'position':
      return { ...state, position: null };
    case 'hidden':
      return { ...state, hidden: false };
    case 'readOnly':
      return { ...state, readOnly: false };
  }
}

/** Whether the state sets the kind. */
export function setsKind(state: OperatorState, kind: OperatorKind): boolean {
  switch (kind) {
    case 'label':
      return textSet(state.labels);
    case 'help':
      return textSet(state.helps);
    case 'placeholder':
      return textSet(state.placeholders);
    case 'position':
      return state.position !== null;
    case 'hidden':
      return state.hidden;
    case 'readOnly':
      return state.readOnly;
  }
}

// ---------------------------------------------------------------------------
// Checks before the request, and the server's refusal mapped back
// ---------------------------------------------------------------------------

/** A problem on one key's kind (`key` for the key itself). */
export interface FieldIssue {
  readonly key: string;
  readonly kind: OperatorKind | 'key';
  readonly code: FormLayoutOverrideCode;
}

/**
 * FR-092 on the screen: a text set in one language is set in every supported
 * language, and each within its budget — the same checks the Command runs, so
 * a Save the server would refuse sends nothing.
 */
export function draftIssues(draft: LayoutDraft, keys: readonly string[]): FieldIssue[] {
  const issues: FieldIssue[] = [];
  for (const key of keys) {
    const state = draft[key];
    if (state === undefined) continue;
    for (const { kind, property } of TEXT_KINDS) {
      const texts = state[property];
      if (!textSet(texts)) continue;
      if (SUPPORTED_LANGUAGES.some((language) => (texts[language] ?? '').trim() === '')) {
        issues.push({ key, kind, code: 'language-missing' });
      } else if (SUPPORTED_LANGUAGES.some((language) => [...(texts[language] ?? '').trim()].length > FORM_LAYOUT_TEXT_LIMITS[kind])) {
        issues.push({ key, kind, code: 'too-long' });
      }
    }
  }
  return issues;
}

const DETAIL_PATH = /^fields\.(\d+)\.([A-Za-z]+)$/u;

/** `422 FORM_LAYOUT_OVERRIDE_INVALID`'s `details`, as issues on the keys the request sent. */
export function fieldIssuesOf(sent: readonly FormLayoutFieldInput[], details: readonly FormLayoutOverrideInvalidDetail[]): FieldIssue[] {
  const issues: FieldIssue[] = [];
  for (const detail of details) {
    const match = DETAIL_PATH.exec(detail.path);
    if (match === null) continue;
    const entry = sent[Number(match[1])];
    if (entry === undefined) continue;
    issues.push({ key: entry.key, kind: match[2] as FieldIssue['kind'], code: detail.code });
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Layout: the reorder and the preview (D-300.14)
// ---------------------------------------------------------------------------

function fieldOf(detail: FormLayoutDetail, key: string): Field | undefined {
  return detail.fields.find((entry) => entry.key === key);
}

/** The form's core keys, in declared order. */
export function formKeys(detail: FormLayoutDetail): string[] {
  return detail.sections.flatMap((section) => section.keys);
}

/** A position the form can honour: an anchor it shows (not the key itself), else a section it declares. */
function honoured(detail: FormLayoutDetail, key: string, position: OperatorPosition | null): OperatorPosition | null {
  if (position === null) return null;
  const anchor = position.before ?? position.after;
  if (anchor !== undefined) return formKeys(detail).includes(anchor) && anchor !== key ? position : null;
  if (position.section !== undefined) return detail.sections.some((section) => section.key === position.section) ? position : null;
  return null;
}

/** Whether the operator layer applies to the field as it stands (`rowInForce`'s visible half). */
const operatorApplies = (entry: Field | undefined): boolean => entry !== undefined && entry.status === 'active';

/**
 * Each core key's effective move — the operator's when it sets one the form can
 * honour, else a present code module's — through contracts' one
 * `applyFieldMoves`, as the server lays the form out.
 */
export function layoutSections(detail: FormLayoutDetail, draft: LayoutDraft): FormLayoutSectionKeys[] {
  const moves: FormLayoutMove[] = [];
  for (const key of formKeys(detail)) {
    const entry = fieldOf(detail, key);
    const fromOperator = operatorApplies(entry) ? honoured(detail, key, draft[key]?.position ?? null) : null;
    if (fromOperator !== null) {
      moves.push({ moduleId: OPERATOR_LAYER_MODULE, key, ...fromOperator });
      continue;
    }
    const code = entry?.code.find((layer) => layer.values.position !== undefined);
    if (code?.values.position !== undefined) moves.push({ moduleId: code.module, key, ...positionOf(code.values.position) });
  }
  return applyFieldMoves(detail.sections, moves);
}

/**
 * The draft after moving `key` one place within its section: before its
 * previous neighbour, or after its next one. `null` at either end.
 */
export function moveField(detail: FormLayoutDetail, draft: LayoutDraft, key: string, delta: -1 | 1): LayoutDraft | null {
  const section = layoutSections(detail, draft).find((candidate) => candidate.keys.includes(key));
  if (section === undefined) return null;
  const neighbour = section.keys[section.keys.indexOf(key) + delta];
  if (neighbour === undefined) return null;
  const state = draft[key] ?? emptyState();
  return { ...draft, [key]: { ...state, position: delta === -1 ? { before: neighbour } : { after: neighbour } } };
}

/** A wire position (its members optional, `undefined` allowed) as a position with only the members it sets. */
export function positionOf(position: { readonly section?: string | undefined; readonly before?: string | undefined; readonly after?: string | undefined }): OperatorPosition {
  return {
    ...(position.section === undefined ? {} : { section: position.section }),
    ...(position.before === undefined ? {} : { before: position.before }),
    ...(position.after === undefined ? {} : { after: position.after }),
  };
}

/** The value a code layer sets for a kind, and the module that set it. */
export function codeLayerOf(entry: Field | undefined, kind: 'label' | 'help' | 'placeholder'): { module: string; origin: string; text: EffectiveText } | null {
  for (const layer of entry?.code ?? []) {
    const text = layer.values[kind];
    if (text !== undefined) return { module: layer.module, origin: layer.origin, text };
  }
  return null;
}

const operatorText = (texts: Readonly<Record<string, string>> | undefined): EffectiveText | undefined =>
  texts !== undefined && SUPPORTED_LANGUAGES.every((language) => (texts[language] ?? '').trim() !== '')
    ? { source: 'operator', text: Object.fromEntries(SUPPORTED_LANGUAGES.map((language) => [language, texts[language]!.trim()])) }
    : undefined;

/** Whether a key is a slot's wire key rather than one of the form's fields. */
export const isSlotKey = (detail: FormLayoutDetail, key: string): boolean =>
  detail.slots.some((slot) => slot.key === key) || (!detail.fields.some((entry) => entry.key === key) && key.includes('.'));

/**
 * The effective form the draft would serve — the live preview's (§6), laid out
 * by the kit as the served one is. Operator text needs every language, as the
 * Command does; `hidden` and `readOnly` only add to code's; a core-required
 * field is never hidden.
 */
export function previewForm(detail: FormLayoutDetail, draft: LayoutDraft): EffectiveForm {
  let order = 0;
  const fields: EffectiveField[] = [];
  for (const section of layoutSections(detail, draft)) {
    for (const key of section.keys) {
      const entry = fieldOf(detail, key);
      const state = operatorApplies(entry) ? draft[key] : undefined;
      const code = (kind: 'label' | 'help' | 'placeholder'): EffectiveText | undefined => codeLayerOf(entry, kind)?.text;
      const label = operatorText(state?.labels) ?? code('label');
      const help = operatorText(state?.helps) ?? code('help');
      const placeholder = operatorText(state?.placeholders) ?? code('placeholder');
      const codeHides = entry?.code.some((layer) => layer.values.hidden === true) ?? false;
      const codeReadOnly = entry?.code.some((layer) => layer.values.readOnly === true) ?? false;
      fields.push({
        key,
        ...(label === undefined ? {} : { label }),
        ...(help === undefined ? {} : { help }),
        ...(placeholder === undefined ? {} : { placeholder }),
        section: section.key,
        order: order++,
        readOnly: codeReadOnly || (state?.readOnly ?? false),
        hidden: entry?.core?.required !== true && (codeHides || (state?.hidden ?? false)),
        control: null,
        overriddenBy: [],
        operatorKinds: [],
      });
    }
  }
  const inForce = new Map(detail.slots.map((slot) => [slot.key, slot.status]));
  const slots: EffectiveSlotOverride[] = [];
  for (const key of Object.keys(draft).filter((candidate) => isSlotKey(detail, candidate)).sort()) {
    const status = inForce.get(key) ?? 'active';
    const state = draft[key]!;
    if (status !== 'active' || sameState(state, emptyState())) continue;
    const label = operatorText(state.labels);
    const help = operatorText(state.helps);
    const position = honoured(detail, key, state.position);
    slots.push({
      key,
      ...(label === undefined ? {} : { label }),
      ...(help === undefined ? {} : { help }),
      ...(position === null ? {} : { position: { ...position } }),
      hidden: state.hidden,
      operatorKinds: [],
    });
  }
  return { id: detail.id, fieldSet: detail.fieldSet, fields, ...(slots.length === 0 ? {} : { slots }) };
}

// ---------------------------------------------------------------------------
// Slot rows (D-300.17)
// ---------------------------------------------------------------------------

/** One slot the screen lists: a contribution, a stored row, or both. */
export interface SlotRow {
  readonly key: string;
  readonly status: FormLayoutRowStatus;
  /** A present module contributes it to this form, and the reader may see it. */
  readonly contributed: boolean;
  readonly row: FormLayoutDetail['slots'][number] | null;
}

/**
 * The slots the screen lists, in key order: every slot a present, permitted
 * contribution adds to this form, and every stored slot row. A row the server
 * calls `active` that no such contribution declares is `orphaned` — the
 * server cannot see contributions, so this half of the status is the
 * screen's (`operator-form-layout.md` §2).
 */
export function slotRowsOf(detail: FormLayoutDetail, contributed: readonly { readonly key: string }[]): SlotRow[] {
  const offered = new Set(contributed.map((slot) => slot.key));
  const stored = new Map(detail.slots.map((slot) => [slot.key, slot]));
  const keys = [...new Set([...offered, ...stored.keys()])].sort();
  return keys.map((key): SlotRow => {
    const row = stored.get(key) ?? null;
    const isOffered = offered.has(key);
    const status: FormLayoutRowStatus = row === null ? 'active' : row.status === 'active' && !isOffered ? 'orphaned' : row.status;
    return { key, status, contributed: isOffered, row };
  });
}
