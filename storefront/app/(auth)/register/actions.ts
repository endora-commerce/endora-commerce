'use server';

import { headers } from 'next/headers';
import { ERROR_CODES, taxIdProblem } from '@endora-commerce/contracts';
import { registerOrganization } from '../../../lib/api/auth';
import { StorefrontApiError } from '../../../lib/api/client';
import { getRegistrationCustomFields } from '../../../lib/api/custom-field-input';
import { lookupCompany, type LookupCompanyOutcome } from '../../../lib/api/registry-lookup';
import {
  applyLookupOutcome,
  companyValuesOf,
  customFieldErrorsOf,
  customFieldsFromFormData,
  lookupIdFromFormData,
  lookupStateOf,
  refusedRegistration,
  valuesFromFormData,
  type RegisterCustomFieldGroups,
  type RegisterFormState,
  type RegisterFormValues,
  type RegisterLookupState,
} from '../../../lib/auth/register-form-state';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { tForLocale } from '../../../lib/i18n/messages';
import { getServerContext } from '../../../lib/server-context';

/**
 * Feature 173 — the business registration form's server actions
 * (`specs/173-registration-registry-lookup/contracts/storefront-ux.md` §3,
 * research R-10).
 *
 * `registerFormAction` is the form's one `useActionState` action and dispatches
 * on the submitter's `intent`. Without JavaScript the browser posts the form to
 * it and Next renders the page with the returned state, so a lookup comes back
 * pre-filled and a refusal comes back with everything typed — except the
 * password, which never enters the state — and nothing in the URL (the owner's
 * PR #715 ruling). A refusal used to redirect with `?error=<message>`.
 *
 * `lookupCompanyAction` is the same lookup for the JavaScript path, which fills
 * the fields in place without submitting the form.
 *
 * Feature 175 (`specs/175-buyer-input-custom-fields/` research R-10) — the
 * custom fields open on `organization.register` are read again here, from the
 * same cache the page read them from, so each posted `cf.<group>.<key>` is
 * understood by its value type: `organization` is sent as
 * `organization.customFieldValues`, `customer` as `firstUser.customFieldValues`.
 * A refusal returns them as typed, with each refused field named.
 */

/** The buyer's address as the request reached the storefront, for the backend's per-client limit. */
async function forwardedFor(): Promise<string | null> {
  return (await headers()).get('x-forwarded-for');
}

/** An empty tax ID is answered here: there is nothing to ask a registry about. */
async function lookupOrEmpty(values: Pick<RegisterFormValues, 'taxId' | 'country'>): Promise<LookupCompanyOutcome> {
  if (values.taxId.trim() === '') {
    return {
      kind: 'answer',
      data: {
        status: 'invalid_tax_id',
        lookupId: null,
        normalizedTaxId: null,
        country: values.country,
        source: null,
        company: null,
        fetchedAt: null,
      },
    };
  }
  return await lookupCompany({ taxId: values.taxId, country: values.country, forwardedFor: await forwardedFor() });
}

/** Issue #3292 — a refused tax id, said at its field and in the form's alert. */
function refusedTaxId(
  previous: RegisterFormState,
  formData: FormData,
  message: string,
  customFields: RegisterCustomFieldGroups,
): RegisterFormState {
  const refusal = { code: ERROR_CODES.ORGANIZATION_TAX_ID_INVALID, message };
  return refusedRegistration(previous, formData, refusal, {
    customFields,
    fieldErrors: { 'organization.taxId': refusal },
  });
}

export async function registerFormAction(previous: RegisterFormState, formData: FormData): Promise<RegisterFormState> {
  const values = valuesFromFormData(formData);
  const { locale, ctx } = await getServerContext();
  const customFields = customFieldsFromFormData(formData, await getRegistrationCustomFields({ locale }));
  if (formData.get('intent') === 'lookup') {
    return applyLookupOutcome({ ...previous, values, customFields: customFields.typed }, await lookupOrEmpty(values));
  }

  // Issue #3292 — the backend's own rule, before anything is sent: a Polish tax id whose last
  // digit does not match is refused at its field, with everything typed kept.
  if (values.taxId.trim() !== '' && taxIdProblem({ taxId: values.taxId, country: values.country }) !== null) {
    return refusedTaxId(previous, formData, tForLocale(locale)('auth.register.taxIdChecksum'), customFields.typed);
  }

  const registryLookupId = lookupIdFromFormData(formData);
  // `specs/191-membership-join-requests/` FR-044 — sent only when typed; the
  // backend ignores it unless the registration becomes a join request.
  const joinRequestNote = (values.joinRequestNote ?? '').trim();
  try {
    await registerOrganization(
      {
        organization: {
          name: values.organizationName,
          taxId: values.taxId,
          registeredAddress: {
            street: values.street,
            city: values.city,
            postalCode: values.postalCode,
            country: values.country,
          },
          ...(customFields.request.organization ? { customFieldValues: customFields.request.organization } : {}),
        },
        firstUser: {
          email: values.email,
          password: (formData.get('password') as string | null) ?? '',
          firstName: values.firstName,
          lastName: values.lastName,
          ...(customFields.request.customer ? { customFieldValues: customFields.request.customer } : {}),
        },
        acceptedTermsVersion: (formData.get('acceptedTermsVersion') as string | null) ?? '2025-01',
        ...(registryLookupId ? { registryLookupId } : {}),
        ...(joinRequestNote !== '' ? { joinRequestNote } : {}),
      },
      // Issue #1323 — carries the page language, from which the backend records the account's
      // e-mail language.
      ctx,
    );
  } catch (err) {
    if (err instanceof StorefrontApiError && err.code === ERROR_CODES.ORGANIZATION_TAX_ID_INVALID) {
      return refusedTaxId(previous, formData, tForLocale(locale)('auth.register.taxIdChecksum'), customFields.typed);
    }
    if (err instanceof StorefrontApiError) {
      return refusedRegistration(
        previous,
        formData,
        { code: err.code, message: err.detail },
        {
          customFields: customFields.typed,
          ...(err.code === 'CUSTOM_FIELD_VALUE_INVALID' ? { fieldErrors: customFieldErrorsOf(err.details) } : {}),
        },
      );
    }
    const t = tForLocale(locale);
    return refusedRegistration(
      previous,
      formData,
      { code: 'INTERNAL', message: t('auth.register.failed') },
      { customFields: customFields.typed },
    );
  }
  // Issue #745 — no address in the URL: it is personal data, and the page would print it.
  // Nor the tax ID or a company. One acknowledgement for every registration: the
  // reply is the same whatever the tax ID, and the outcome arrives by e-mail.
  return await localeRedirect('/register?status=submitted');
}

export async function lookupCompanyAction(input: {
  taxId: string;
  country: string;
}): Promise<{ lookup: RegisterLookupState; company: Partial<RegisterFormValues> | null }> {
  const outcome = await lookupOrEmpty({
    taxId: String(input.taxId ?? ''),
    country: String(input.country ?? '').trim().toUpperCase() || 'PL',
  });
  return { lookup: lookupStateOf(outcome), company: companyValuesOf(outcome) };
}
