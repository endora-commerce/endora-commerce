import { ERROR_CODES, isCustomFieldValidationFailure, type CustomFieldValuePort } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * A custom-field bag merged and validated by `custom_fields`' value service,
 * as every write of this module holds it: a value that breaks its definition
 * is 422 `CUSTOM_FIELD_VALUE_INVALID` with one issue per field, each naming it
 * (`{ path, issue }`). The admin create and edit, and the merge's start and
 * finalize (`specs/223-project-value-and-parties/` FR-046), answer the same
 * refusal through this one mapping.
 *
 * Narrowed structurally rather than by `instanceof`: the error class is a file
 * in `custom_fields`' directory, and the guard is what
 * `@endora-commerce/contracts` publishes in its place. Anything that is not the
 * validation failure — a `ModuleDisabledError` of the gated port included — is
 * re-thrown as it is.
 */
export async function mergeOrganizationCustomFields(
  values: Pick<CustomFieldValuePort, 'validateAndMerge'>,
  host: 'organization' | 'customer',
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  try {
    return await values.validateAndMerge(host, current, patch);
  } catch (err) {
    if (isCustomFieldValidationFailure(err)) {
      throw new HttpError(
        422,
        ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID,
        'One or more custom fields are invalid.',
        err.errors.map((e) => ({ path: e.field, issue: e.message })),
      );
    }
    throw err;
  }
}
