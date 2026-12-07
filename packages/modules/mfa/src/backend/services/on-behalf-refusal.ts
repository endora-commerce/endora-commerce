import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * How a customer signs in — their two-step verification, the identities linked
 * to their account, their organization's two-step requirement — is the account
 * holder's to change. An administrator acting in the customer's session on
 * their behalf can do what the customer does in the shop, but not this: a
 * change made there would outlive the session and decide who can get into the
 * account afterwards.
 *
 * Refused with `403 IMPERSONATION_NOT_PERMITTED` before anything is read or
 * written, so a refusal spends no one-time code and no attempt of the account's
 * sign-in limit.
 */
export function refuseOnBehalf(onBehalf: boolean): void {
  if (!onBehalf) return;
  throw new HttpError(
    403,
    ERROR_CODES.IMPERSONATION_NOT_PERMITTED,
    'Only the account holder can change this. It cannot be changed from a session opened on their behalf.',
  );
}
