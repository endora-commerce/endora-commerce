import type { MfaSubjectRef } from '@endora-commerce/contracts';

/**
 * What an enrolment Command's audit entry may say (issue #2474,
 * `specs/conventions/audit-state.md`).
 *
 * `MfaEnrolment` and `MfaRecoveryCode` are `@GlobalEntity`, but a customer's
 * enrolment is about a customer account, a tenant-scoped record, and every
 * entry is about the account rather than the enrolment row. So the entries
 * carry counts and booleans only. The TOTP secret, its sealed form, a code the
 * holder typed, a recovery code and its hash, and the account label the secret
 * is issued for are never recorded, on either surface.
 */

/**
 * Every top-level key an enrolment entry's state may hold. Anything else is a
 * value until somebody classifies it on purpose —
 * `mfa-enrolment-commands.test.ts` holds every recorded state to this list.
 */
export const MFA_ENROLMENT_AUDIT_KEYS: ReadonlySet<string> = new Set([
  // `mfa.reset`: whether the reset removed an enrolment.
  'affected',
  // `mfa.reset_bulk`: how many accounts were asked for, reset and skipped.
  'requested',
  'skipped',
]);

/** The audit-log object type of the account an enrolment belongs to. */
export function mfaAccountObjectType(
  subjectType: MfaSubjectRef['subjectType'],
): 'customer_account' | 'admin_user' {
  return subjectType === 'admin' ? 'admin_user' : 'customer_account';
}
