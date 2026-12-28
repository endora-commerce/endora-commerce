import { LockMode } from '@mikro-orm/core';
import { ERROR_CODES, isUuidShape } from '@endora-commerce/contracts';
import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { CustomerAccount } from '../entities/customer-account.entity.js';

/**
 * `customer_account.history_redaction_recorded` (issue #3585) — the version of
 * the redaction rules that erased the account's audit history. `customers`'
 * retention sweep runs it once the redaction has succeeded: in the cascade of a
 * new anonymization, before the account's own scrub, and for an account
 * anonymized under older rules, after its history was redacted again.
 *
 * - The row is locked before the version is read, so two ticks write it once.
 * - It only raises: an account at `version` or above is answered unchanged and
 *   nothing is recorded (`skipAudit`), so a re-run is idempotent.
 * - The entry holds the two numbers and nothing else.
 *
 * It writes no field of the customer-account field set and announces nothing.
 *
 * **A declared erasure** (D-296.13, the manifest's `erasureActions`): it is a
 * step of an account's erasure, so a catch-all `admit` that lets
 * `customer_account.anonymized` through lets it through too. It carries the
 * grant `ctx.erasureGrant('customer_account.history_redaction_recorded')`.
 */
export function makeRecordHistoryRedactionCommand(input: {
  readonly customerAccountId: string;
  readonly version: number;
  /** The module's erasure grant for this action; without it the composed bus refuses the write. */
  readonly erasure?: ErasureGrant | undefined;
}): Command<CustomerAccount> {
  return {
    action: 'customer_account.history_redaction_recorded',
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
      const before = row.historyRedactionVersion ?? null;
      if (before !== null && before >= input.version) return { result: row, skipAudit: true };
      row.historyRedactionVersion = input.version;
      await em.flush();
      return {
        result: row,
        before: { historyRedactionVersion: before },
        after: { historyRedactionVersion: input.version },
      };
    },
  };
}

function customerNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
}
