import { defineEnumLabels, type EnumLabels } from '@endora-commerce/admin-kit/lib';
import type { FieldOverrideKind, FormLayoutOverrideCode, FormLayoutRowStatus, FormLayoutUndoResponse } from '@endora-commerce/contracts';

/**
 * The operator form layout screen's vocabularies (`module-i18n.md`: an enum
 * value is a code, and the screen shows its label). A value a map does not
 * declare — a field set a later module adds — is shown as itself.
 */

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** The record a field set describes, in the operator's words. */
export const fieldSetLabels = defineEnumLabels({
  organization: 'formLayout.fieldSet.organization',
  customer_account: 'formLayout.fieldSet.customer_account',
  opportunity: 'formLayout.fieldSet.opportunity',
  project: 'formLayout.fieldSet.project',
  product: 'formLayout.fieldSet.product',
});

/** A form's own part of its id (`organization.edit` → `edit`). */
export const formKindLabels = defineEnumLabels({
  create: 'formLayout.formKind.create',
  edit: 'formLayout.formKind.edit',
});

/** "Organization: edit" — the record and the form; an unknown either way is shown as itself. */
export function formName(t: Translate, formId: string, fieldSet: string): string {
  const local = formId.startsWith(`${fieldSet}.`) ? formId.slice(fieldSet.length + 1) : formId;
  return t('formLayout.formName', { record: fieldSetLabels.label(t, fieldSet), form: formKindLabels.label(t, local) });
}

export const rowStatusLabels = defineEnumLabels<FormLayoutRowStatus>({
  active: 'formLayout.status.active',
  'owner-absent': 'formLayout.status.owner-absent',
  orphaned: 'formLayout.status.orphaned',
  'no-longer-accepted': 'formLayout.status.no-longer-accepted',
});

/** What a row the form does not apply means for the operator, and what to do. */
export const rowStatusExplanations = defineEnumLabels<Exclude<FormLayoutRowStatus, 'active'>>({
  'owner-absent': 'formLayout.status.explain.owner-absent',
  orphaned: 'formLayout.status.explain.orphaned',
  'no-longer-accepted': 'formLayout.status.explain.no-longer-accepted',
});

export const originLabels = defineEnumLabels<'core' | 'deployment' | 'package'>({
  core: 'formLayout.origin.core',
  deployment: 'formLayout.origin.deployment',
  package: 'formLayout.origin.package',
});

/** Every override kind a code layer can list, the operator's six first. */
export const kindLabels: EnumLabels<FieldOverrideKind> = defineEnumLabels<FieldOverrideKind>({
  label: 'formLayout.kind.label',
  help: 'formLayout.kind.help',
  placeholder: 'formLayout.kind.placeholder',
  position: 'formLayout.kind.position',
  hidden: 'formLayout.kind.hidden',
  readOnly: 'formLayout.kind.readOnly',
  default: 'formLayout.kind.default',
  control: 'formLayout.kind.control',
  behaviour: 'formLayout.kind.behaviour',
  visibleWhen: 'formLayout.kind.visibleWhen',
  validation: 'formLayout.kind.validation',
  requiredWhen: 'formLayout.kind.requiredWhen',
  writePermission: 'formLayout.kind.writePermission',
});

/** `422 FORM_LAYOUT_OVERRIDE_INVALID`'s codes, and the screen's own checks, as sentences on the field. */
export const overrideCodeLabels = defineEnumLabels<FormLayoutOverrideCode>({
  'override-not-accepted': 'formLayout.error.override-not-accepted',
  'hidden-required-field': 'formLayout.error.hidden-required-field',
  'required-not-fillable': 'formLayout.error.required-not-fillable',
  'unknown-field': 'formLayout.error.unknown-field',
  'unknown-section': 'formLayout.error.unknown-section',
  'unknown-form': 'formLayout.error.unknown-form',
  'language-missing': 'formLayout.error.language-missing',
  'too-long': 'formLayout.error.too-long',
});

export type UndoConflictReason = FormLayoutUndoResponse['conflicts'][number]['reason'];

export const undoReasonLabels = defineEnumLabels<UndoConflictReason>({
  changed_since_operation: 'formLayout.undo.reason.changed_since_operation',
  missing: 'formLayout.undo.reason.missing',
  'no-longer-valid': 'formLayout.undo.reason.no-longer-valid',
});

/** A list of kinds as the operator reads it: "label, hidden". */
export function kindList(t: Translate, kinds: readonly string[]): string {
  return kinds.map((kind) => kindLabels.label(t, kind)).join(', ');
}
