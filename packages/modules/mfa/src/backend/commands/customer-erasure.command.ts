import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { MfaEnrolment } from '../entities/mfa-enrolment.entity.js';
import { MfaSocialIdentity } from '../entities/mfa-social-identity.entity.js';

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const MFA_ERASE_FOR_ACCOUNT_ACTION = 'mfa.erase_for_account';

export interface ErasedMfaRows {
  readonly deletedSocialIdentities: number;
  readonly deletedEnrolments: number;
}

/**
 * `mfa.erase_for_account` (issue #3935) — the links to an external sign-in provider and the authenticator
 * enrolments of a customer are deleted once the account is anonymised; the recovery codes go with
 * their enrolment (the foreign key cascades). An administrator's rows are never touched.
 *
 * Filed under the account, with counts only. Nothing to delete, no entry. The caller runs it in the
 * system scope: the rows belong to the account's organization, whoever runs the anonymisation.
 */
export function makeEraseMfaForAccountCommand(customerAccountId: string, erasure: ErasureGrant): Command<ErasedMfaRows> {
  return {
    action: MFA_ERASE_FOR_ACCOUNT_ACTION,
    objectType: 'customer_account',
    objectId: customerAccountId,
    erasure,
    run: async ({ em }) => {
      const result = {
        deletedSocialIdentities: await em.nativeDelete(MfaSocialIdentity, { subjectType: 'customer', subjectId: customerAccountId }),
        deletedEnrolments: await em.nativeDelete(MfaEnrolment, { subjectType: 'customer', subjectId: customerAccountId }),
      };
      if (result.deletedSocialIdentities + result.deletedEnrolments === 0) return { result, skipAudit: true };
      return { result, before: null, after: { ...result } };
    },
  };
}
