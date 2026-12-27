import type { FederatedLinkErrorCode } from '@endora-commerce/contracts';
import type { MessageKey } from '../i18n/messages';
import { defineUrlErrors } from '../url-errors';

/**
 * The two-step verification refusals a page can name (issue #745), shared by
 * `/account/security` and the sign-in pages. **A code travels, never a
 * sentence** — see `lib/url-errors.ts`.
 */
export const MFA_API_ERROR_KEYS = {
  MFA_INVALID_CODE: 'auth.mfa.error.MFA_INVALID_CODE',
  MFA_INVALID_CHALLENGE: 'auth.mfa.error.MFA_INVALID_CHALLENGE',
  MFA_TOO_MANY_ATTEMPTS: 'auth.mfa.error.MFA_TOO_MANY_ATTEMPTS',
  MFA_WRONG_SURFACE: 'auth.mfa.error.MFA_WRONG_SURFACE',
  MFA_ALREADY_ENROLLED: 'auth.mfa.error.MFA_ALREADY_ENROLLED',
  MFA_NO_PENDING_ENROLMENT: 'auth.mfa.error.MFA_NO_PENDING_ENROLMENT',
  MFA_NO_ACTIVE_ENROLMENT: 'auth.mfa.error.MFA_NO_ACTIVE_ENROLMENT',
  MFA_NOT_ENABLED: 'auth.mfa.error.MFA_NOT_ENABLED',
  MFA_REAUTH_REQUIRED: 'auth.mfa.error.MFA_REAUTH_REQUIRED',
  MFA_SOCIAL_LAST_CREDENTIAL: 'auth.mfa.error.MFA_SOCIAL_LAST_CREDENTIAL',
  MFA_LAST_FACTOR_REQUIRED: 'auth.mfa.error.MFA_LAST_FACTOR_REQUIRED',
  // A password given to switch two-step verification off is counted against
  // the sign-in attempt limit.
  CUSTOMER_AUTHENTICATION_THROTTLED: 'auth.error.CUSTOMER_AUTHENTICATION_THROTTLED',
  // How the account signs in is its holder's to change, not a session an
  // administrator opened on their behalf.
  IMPERSONATION_NOT_PERMITTED: 'account.error.IMPERSONATION_NOT_PERMITTED',
} as const;

/**
 * Whether the store has no two-step verification to offer (issue #3221). Without its encryption
 * key the backend serves none of the two-step routes, while the `mfa` module is still present, so
 * a call to one gets the backend's own `404 NOT_FOUND`. A 404 without its envelope (`INTERNAL`)
 * came from something else and is not this. Only for those routes: none of them answers 404 itself.
 */
export function isTwoStepNotSetUp(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const { status, code } = err as Partial<Record<'status' | 'code', unknown>>;
  return status === 404 && code === 'NOT_FOUND';
}

/**
 * A provider link started from the account settings page comes back to it: the API's
 * refusals of the ticket, and the federated callback's refusals of the link
 * (`federatedLinkErrorCodeSchema`).
 */
const LINK_ERROR_KEYS = {
  unknown_provider: 'auth.federated.error.unknownProvider',
  provider_unavailable: 'auth.federated.error.providerUnavailable',
  sign_in_cancelled: 'auth.federated.error.cancelled',
  sign_in_expired: 'auth.federated.error.expired',
  sign_in_failed: 'auth.security.failed',
  identity_linked_elsewhere: 'account.socialLinks.error.linkedElsewhere',
} as const satisfies Record<FederatedLinkErrorCode, MessageKey>;

/** `/account/security?error=<code>`. */
export const SECURITY_ERRORS = defineUrlErrors({
  api: {
    ...MFA_API_ERROR_KEYS,
    MFA_SOCIAL_PROVIDER_ALREADY_LINKED: 'account.socialLinks.error.providerAlreadyLinked',
    CURRENT_PASSWORD_INVALID: 'account.password.error.CURRENT_PASSWORD_INVALID',
  },
  // Issue #3248 — the storefront cannot seal the cookies the steps pass on (`cookie-secret.ts`).
  own: { FAILED: 'auth.security.failed', MFA_UNAVAILABLE: 'auth.mfa.unavailable', ...LINK_ERROR_KEYS },
  generic: 'FAILED',
});
