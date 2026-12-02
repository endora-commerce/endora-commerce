'use server';

import { headers } from 'next/headers';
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

/**
 * `specs/191-membership-join-requests/` (`contracts/storefront-api.md` §1) — the
 * join path's two refusals, in the storefront's own words: the company's daily
 * limit, and a company that changed between the check and the write.
 */
const JOIN_REQUEST_REFUSAL_KEYS = {
  ORGANIZATION_JOIN_REQUEST_LIMIT: 'auth.register.error.joinRequestLimit',
  REGISTRATION_CONFLICT_CHANGED: 'auth.register.error.registrationConflictChanged',
} as const;

function joinRequestRefusalKey(code: string): (typeof JOIN_REQUEST_REFUSAL_KEYS)[keyof typeof JOIN_REQUEST_REFUSAL_KEYS] | null {
  return Object.prototype.hasOwnProperty.call(JOIN_REQUEST_REFUSAL_KEYS, code)
    ? JOIN_REQUEST_REFUSAL_KEYS[code as keyof typeof JOIN_REQUEST_REFUSAL_KEYS]
    : null;
}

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

export async function registerFormAction(previous: RegisterFormState, formData: FormData): Promise<RegisterFormState> {
  const values = valuesFromFormData(formData);
  const { locale, ctx } = await getServerContext();
  const customFields = customFieldsFromFormData(formData, await getRegistrationCustomFields({ locale }));
  if (formData.get('intent') === 'lookup') {
    return applyLookupOutcome({ ...previous, values, customFields: customFields.typed }, await lookupOrEmpty(values));
  }

  const registryLookupId = lookupIdFromFormData(formData);
  // `specs/191-membership-join-requests/` FR-044 — sent only when typed; the
  // backend ignores it unless the registration becomes a join request.
  const joinRequestNote = (values.joinRequestNote ?? '').trim();
  let outcome: Awaited<ReturnType<typeof registerOrganization>>['outcome'] | undefined;
  try {
    const result = await registerOrganization(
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
    outcome = result?.outcome;
  } catch (err) {
    if (err instanceof StorefrontApiError) {
      const own = joinRequestRefusalKey(err.code);
      return refusedRegistration(
        previous,
        formData,
        { code: err.code, message: own ? tForLocale(locale)(own) : err.detail },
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
  // `specs/191-membership-join-requests/` — nor the tax ID or the company of a join request.
  return await localeRedirect(outcome === 'join_request_sent' ? '/register?status=join-requested' : '/register?status=pending');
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
