'use server';

import { StorefrontApiError } from '../../../lib/api/client';
import {
  getOrganizationCustomFields,
  updateOrganizationCustomFields,
} from '../../../lib/api/organization-custom-fields';
import {
  accountCustomFieldsFromFormData,
  accountFieldErrorsOf,
  type AccountCustomFieldsState,
} from '../../../lib/account/organization-custom-fields';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { getServerContext } from '../../../lib/server-context';
import { getSessionCookie } from '../../../lib/session';

/**
 * Issue #2067 — the save of the company page's custom fields
 * (`organization.account`).
 *
 * The fields are read again here, so each posted `cf.organization.<key>` is
 * understood by its value type and only the fields this member may edit are
 * sent, and of those only the ones whose value changed; a save that changes
 * nothing sends nothing. A success lands on the page with `?status=saved`; a
 * refusal answers as `useActionState` state — its code, each refused field,
 * and everything as typed — so nothing typed travels in a URL (owner ruling on
 * PR #715). Whether the member may edit, and which fields, is the API's to
 * judge.
 */

const PAGE = '/organization';

export async function updateOrganizationCustomFieldsAction(
  _previous: AccountCustomFieldsState,
  formData: FormData,
): Promise<AccountCustomFieldsState> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const { ctx } = await getServerContext();
  const editable = (await getOrganizationCustomFields(session, ctx)).filter((field) => field.editable);
  if (editable.length === 0) return await localeRedirect(PAGE);

  const { typed, values } = accountCustomFieldsFromFormData(formData, editable);
  if (Object.keys(values).length === 0) return await localeRedirect(`${PAGE}?status=saved`);
  try {
    await updateOrganizationCustomFields(session, ctx, values);
  } catch (err) {
    const code = err instanceof StorefrontApiError ? err.code : 'INTERNAL';
    return {
      error: code,
      fieldErrors:
        err instanceof StorefrontApiError && code === 'CUSTOM_FIELD_VALUE_INVALID' ? accountFieldErrorsOf(err.details) : {},
      typed,
    };
  }
  return await localeRedirect(`${PAGE}?status=saved`);
}
