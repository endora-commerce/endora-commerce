import type { CustomerCustomField } from '@endora-commerce/contracts';
import {
  customFieldErrorsOf,
  customFieldName,
  customFieldRequestValue,
  typedCustomFieldValue,
  type RegisterCustomFieldValue,
  type RegisterFieldError,
} from '../auth/register-form-state';
import type { tForLocale } from '../i18n/messages';

/**
 * Issue #2067 — the pure half of the company page's custom fields
 * (`organization.account`): the edit form's state, reading a posted form into
 * the patch, the values the form is seeded with, and how a read-only value is
 * said.
 *
 * The form reuses the registration's controls (`CustomFieldInputs`) in the
 * `organization` group, so a posted field is `cf.organization.<key>` and a
 * refusal is keyed `organization.<key>`, as at registration. The account API
 * names a refused field by its key alone; {@link accountFieldErrorsOf} adds
 * the group.
 */

/** The `CustomFieldInputs` group the account form renders its fields in. */
export const ACCOUNT_CUSTOM_FIELDS_GROUP = 'organization' as const;

/** The edit form's `useActionState` state: a refusal, kept as typed. */
export interface AccountCustomFieldsState {
  /** The refusal's code, or `null` before any. */
  error: string | null;
  /** The refused fields, keyed `organization.<key>`. */
  fieldErrors: Record<string, RegisterFieldError>;
  /** What was typed, keyed by field key; `null` before any refusal (the form shows the stored values). */
  typed: Record<string, RegisterCustomFieldValue> | null;
}

export const IDLE_ACCOUNT_CUSTOM_FIELDS: AccountCustomFieldsState = { error: null, fieldErrors: {}, typed: null };

/**
 * The patch a posted form sends, read against the editable fields only — a
 * posted name the form did not offer is never sent. Only a field whose value
 * changed is sent, and an emptied one as `null`, so clearing a value clears
 * it. A field that was empty and still is never is: a required field the
 * Organization never filled would refuse the whole save, and an unset yes/no
 * (an unticked checkbox posts `false`) would turn into "No" (PR #2076 review).
 */
export function accountCustomFieldsFromFormData(
  formData: FormData,
  editable: readonly CustomerCustomField[],
): { typed: Record<string, RegisterCustomFieldValue>; values: Record<string, unknown> } {
  const typed: Record<string, RegisterCustomFieldValue> = {};
  const values: Record<string, unknown> = {};
  for (const field of editable) {
    const value = typedCustomFieldValue(formData, customFieldName(ACCOUNT_CUSTOM_FIELDS_GROUP, field.key), field);
    typed[field.key] = value;
    const sent = customFieldRequestValue(value, field) ?? null;
    if (!unchanged(field, sent)) values[field.key] = sent;
  }
  return { typed, values };
}

/** Whether `sent` says what the field already stores — an unticked yes/no counting as none for an unset one. */
function unchanged(field: CustomerCustomField, sent: unknown): boolean {
  const stored = storedValue(field.value);
  if (stored === null) return sent === null || (field.valueType === 'boolean' && sent === false);
  if (Array.isArray(stored) && Array.isArray(sent)) return sameMembers(stored, sent);
  return stored === sent;
}

/** Whether two multiselect answers pick the same options, in any order. */
function sameMembers(a: readonly unknown[], b: readonly unknown[]): boolean {
  const picked = new Set(a.map(String));
  return a.length === b.length && b.every((v) => picked.has(String(v)));
}

/** A stored value with every kind of "none" read as `null`. */
function storedValue(value: unknown): unknown {
  if (value === undefined || value === null || value === '') return null;
  if (Array.isArray(value) && value.length === 0) return null;
  return value;
}

/** A `422 CUSTOM_FIELD_VALUE_INVALID` envelope's refusals, keyed as the form names its fields. */
export function accountFieldErrorsOf(details: unknown): Record<string, RegisterFieldError> {
  const out: Record<string, RegisterFieldError> = {};
  for (const [field, error] of Object.entries(customFieldErrorsOf(details))) {
    out[`${ACCOUNT_CUSTOM_FIELDS_GROUP}.${field}`] = error;
  }
  return out;
}

/** The stored values, as the form's controls are seeded with them. */
export function seededValues(fields: readonly CustomerCustomField[]): Record<string, RegisterCustomFieldValue> {
  const seeded: Record<string, RegisterCustomFieldValue> = {};
  for (const field of fields) {
    const value = field.value;
    if (value === null || value === undefined) continue;
    if (typeof value === 'boolean') seeded[field.key] = value;
    else if (Array.isArray(value)) seeded[field.key] = value.map(String);
    else seeded[field.key] = String(value);
  }
  return seeded;
}

/**
 * A read-only value as the buyer understands it: an option's label rather
 * than its stored value, Yes / No, and "Not provided" for none.
 */
export function customFieldDisplayValue(field: CustomerCustomField, t: ReturnType<typeof tForLocale>): string {
  const value = field.value;
  if (value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) {
    return t('account.organization.customFields.notProvided');
  }
  if (typeof value === 'boolean') {
    return t(value ? 'account.organization.customFields.yes' : 'account.organization.customFields.no');
  }
  const label = (stored: unknown): string =>
    field.options.find((option) => option.value === stored)?.label ?? String(stored);
  if (Array.isArray(value)) return value.map(label).join(', ');
  return field.valueType === 'select' ? label(value) : String(value);
}

/** The sentence above the form for a refusal's code. */
export function accountCustomFieldsErrorKey(
  code: string | null,
):
  | 'account.organization.customFields.error.invalid'
  | 'account.organization.customFields.error.forbidden'
  | 'account.organization.customFields.error.failed'
  | null {
  if (code === null) return null;
  if (code === 'CUSTOM_FIELD_VALUE_INVALID') return 'account.organization.customFields.error.invalid';
  if (code === 'ORGANIZATION_PERMISSION_REQUIRED') return 'account.organization.customFields.error.forbidden';
  return 'account.organization.customFields.error.failed';
}
