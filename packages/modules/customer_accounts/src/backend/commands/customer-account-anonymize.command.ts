import { LockMode } from '@mikro-orm/core';
import { ERROR_CODES, isUuidShape, normalizeEmailAddress } from '@endora-commerce/contracts';
import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import type { ConsentProofAddressCodec } from '../services/consent-proof-address-codec.js';
import { archiveConsents } from '../services/consent-proof-archive.js';
import type { ConsentProofRetentionYears } from '../services/consent-proof-retention.js';
import { deleteAccountValueChanges } from '../services/customer-account-value-store.js';

/** The name a scrubbed account's first and last name are replaced with. */
export const ANONYMIZED_CUSTOMER_NAME = 'Deleted customer';

/**
 * The placeholder written over `password_hash`. It is deliberately not a hash
 * of anything: the column is NOT NULL, and nothing may authenticate against a
 * scrubbed account. `passwordSetAt` is cleared beside it (issue #222).
 */
export const ANONYMIZED_PASSWORD_HASH = 'anonymized-no-login';

/**
 * Whether an anonymised account still holds something today's scrub erases
 * (issue #843): a block reason, custom field values a pre-#802 scrub left, or a
 * preferred language a pre-#652 scrub left (D-292). Such an account is
 * unfinished, and the Command below finishes it. So is one with rows left in the
 * value store (issue #3627), which the Command finds by deleting them. The residue branch of the
 * sweep's work list (`customer-account-ports.ts`, `dueForAnonymization`) is the
 * same rule as SQL.
 */
export function hasScrubResidue(account: CustomerAccount): boolean {
  return (
    account.blockReason != null ||
    Object.keys(account.customFieldValues ?? {}).length > 0 ||
    account.preferredLanguage != null
  );
}

/** What the scrub answers: the row, and whether this run was the transition. */
export interface AnonymizeOutcome {
  readonly account: CustomerAccount;
  readonly transitioned: boolean;
}

/**
 * `customer_account.anonymized` (`specs/186-aggregate-ports/` T050, issue
 * #1822) — the retention sweep's last write, which was a hand-audited
 * transaction marked `command-coverage-ignore`. It is a Command now with the
 * same action and state; under the sweep's system scope the entry has no
 * actor, as it had.
 *
 * - The row is locked before `anonymizedAt` is read (issue #857): a second
 *   pass waits, then reads the first's commit and finds nothing to scrub.
 * - The scrub clears the e-mail, both names, the credentials, every custom
 *   field value, the block reason and the preferred language (#802, #843,
 *   #652); the entry records which custom-field keys held a value and whether
 *   a reason was set — none of the erased data. The account's communication consents
 *   move to the proof archive (issue #3020), and the entry records how many and whether
 *   the address was kept, encrypted, with them. The earlier
 *   values its history shows are deleted (issue #3627).
 * - An account an earlier scrub left residue on is finished: the residue goes,
 *   `anonymizedAt` stays, one more entry is written (`stateBefore.anonymizedAt`
 *   the first scrub's time) and `transitioned` is `false`, so nothing is
 *   announced twice. A fully anonymised account records nothing (`skipAudit`).
 *
 * `customer_account.anonymized.v1` is announced by the caller after the commit
 * and only on the transition (`CustomerAccountCommandService.anonymize`): its
 * subscribers' work runs inside the sweep step, awaited, as it always has.
 *
 * **A declared erasure** (D-300.54; `specs/189-command-middleware/` D-296.11,
 * D-296.12): it carries `erasure`, the grant this module received from
 * `ctx.erasureGrant('customer_account.anonymized')`. The bus runs it only with
 * that grant, and only then past a deployment's catch-all `admit`.
 */
export function makeAnonymizeCustomerAccountCommand(input: {
  readonly customerAccountId: string;
  /** The module's erasure grant for this action; without it the composed bus refuses the scrub. */
  readonly erasure?: ErasureGrant | undefined;
  /**
   * Encrypts the address kept with the proofs of the account's consents; `null` or absent where no key is
   * configured. It throws on a key that cannot be used, and an account with consents
   * then stays due.
   */
  readonly proofAddressCodec?: (() => ConsentProofAddressCodec | null) | undefined;
  /** Issue #3938 — for how many years those proofs are kept. An account with consents is refused without it. */
  readonly proofRetentionYears?: ConsentProofRetentionYears | undefined;
}): Command<AnonymizeOutcome> {
  return {
    action: 'customer_account.anonymized',
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    ...(input.erasure === undefined ? {} : { erasure: input.erasure }),
    run: async ({ em }) => {
      if (!isUuidShape(input.customerAccountId)) throw customerNotFound();
      const row = await em.findOne(
        CustomerAccount,
        { id: input.customerAccountId },
        { lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      if (!row) throw customerNotFound();
      if (row.anonymizedAt) {
        const storedValueChanges = await deleteAccountValueChanges(em, row.id);
        if (!hasScrubResidue(row) && storedValueChanges === 0) return { result: { account: row, transitioned: false }, skipAudit: true };
        const leftKeys = Object.keys(row.customFieldValues ?? {}).sort();
        const before = {
          anonymizedAt: row.anonymizedAt.toISOString(),
          customFieldKeys: leftKeys,
          hadBlockReason: row.blockReason != null,
        };
        row.blockReason = null;
        row.customFieldValues = {};
        row.preferredLanguage = null;
        await em.flush();
        return {
          result: { account: row, transitioned: false },
          before,
          after: { anonymizedAt: row.anonymizedAt.toISOString() },
        };
      }
      const address = normalizeEmailAddress(row.email);
      row.email = `deleted+${row.id}@anonymized.invalid`;
      row.firstName = ANONYMIZED_CUSTOMER_NAME;
      row.lastName = ANONYMIZED_CUSTOMER_NAME;
      row.passwordHash = ANONYMIZED_PASSWORD_HASH;
      // Issue #222 — the scrubbed hash is a placeholder, not a credential.
      row.passwordSetAt = null;
      row.twoFactorConfirmedAt = null;
      const customFieldKeys = Object.keys(row.customFieldValues ?? {}).sort();
      row.customFieldValues = {};
      const hadBlockReason = row.blockReason != null;
      row.blockReason = null;
      // Issue #652 (D-292) — the language its owner reads is personal data too.
      row.preferredLanguage = null;
      row.anonymizedAt = new Date();
      await em.flush();
      // Issue #3627 — the earlier names and custom-field values its history shows.
      await deleteAccountValueChanges(em, row.id);
      // `specs/215-product-reviews/contracts/consent-proofs.md` §2 — nobody is left to write to, and the shop
      // may still have to show that the customer had agreed.
      const archived = await archiveConsents(
        em,
        { id: row.id, address, anonymizedAt: row.anonymizedAt },
        () => input.proofAddressCodec?.() ?? null,
        async () => {
          if (!input.proofRetentionYears) throw new Error('How long the proofs of consents are kept is not known.');
          return input.proofRetentionYears();
        },
      );
      return {
        result: { account: row, transitioned: true },
        before: {
          anonymizedAt: null,
          customFieldKeys,
          hadBlockReason,
          communicationConsentCount: archived.count,
          ...(archived.count > 0 ? { consentProofAddress: archived.addressKept ? 'encrypted' : 'not_kept' } : {}),
        },
        after: { anonymizedAt: row.anonymizedAt.toISOString() },
      };
    },
  };
}

function customerNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
}
