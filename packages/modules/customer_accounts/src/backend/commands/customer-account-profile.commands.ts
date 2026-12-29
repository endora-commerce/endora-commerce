import { randomUUID } from 'node:crypto';
import { LockMode } from '@mikro-orm/core';
import {
  CUSTOMER_ACCOUNT_EMAIL_VERIFIED_EVENT,
  ERROR_CODES,
  isUuidShape,
  normalizeEmailAddress,
  type CustomerAccountEmailVerifiedEventV1,
  type CustomerAccountOutbox,
  type CustomerAccountProfilePatch,
  type CustomerAccountRecord,
  type CustomerAccountUpdateHookData,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { retireResetTokens } from '../services/credential-withdrawal.js';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { changedKeys } from '../services/customer-account-audit-state.js';
import { accountValues, recordAccountValueChange } from '../services/customer-account-value-store.js';

/**
 * `customer_account.update_profile` and `customer_account.email_verified`
 * (`specs/186-aggregate-ports/` T050, issue #1822).
 *
 * Both were `CustomerAccountMemberWriteService` methods that recorded their
 * entry by hand on the write's unit of work: atomic, but no command hook saw
 * them and they were not reachable from a worker as one recorded operation.
 * They are Commands now, with the action strings and states they recorded.
 */

function accountNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Customer account not found.');
}

/**
 * `customer_account.update_profile` — the e-mail is folded, and a changed one
 * clears `emailVerifiedAt`: the new address is unconfirmed, and keeping the
 * old confirmation would let an operator verify an address by editing it.
 * `409 EMAIL_ALREADY_REGISTERED` when another live account holds the address.
 * The entry names the fields that changed, never the values (D-288): the names'
 * are in this module's value store (issue #3627). A
 * patch that changes nothing records nothing.
 *
 * Hookable, both phases (`specs/193-admin-form-extensions/` FR-110): a hook is
 * handed the after-state through `toRecord`, which the caller builds with
 * what it already knows of the account's second factor — `hookData` cannot
 * await another module.
 */
export function makeUpdateCustomerAccountProfileCommand(input: {
  readonly customerAccountId: string;
  readonly patch: CustomerAccountProfilePatch;
  readonly toRecord: (account: CustomerAccount) => CustomerAccountRecord;
}): Command<CustomerAccount> {
  // Set by `run`, which the bus calls before `hookData` and `outboxData`.
  let changedFields: readonly string[] = [];
  return {
    action: 'customer_account.update_profile',
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    hookData: (account): CustomerAccountUpdateHookData => ({
      customerAccount: input.toRecord(account),
      changedFields,
      changedCustomFields: [],
    }),
    outboxData: (account): CustomerAccountOutbox => ({
      customerAccountId: account.id,
      organizationId: account.organizationId ?? null,
      changedFields,
      changedCustomFields: [],
    }),
    run: async ({ em }) => {
      const account = isUuidShape(input.customerAccountId)
        ? await em.findOne(
            CustomerAccount,
            { id: input.customerAccountId, deletedAt: null },
            // A verification of the old address that commits meanwhile must be seen, or its stamp would stay on the new one.
            { lockMode: LockMode.PESSIMISTIC_WRITE },
          )
        : null;
      if (!account) throw accountNotFound();
      const snapshot = () => ({
        email: account.email,
        firstName: account.firstName,
        lastName: account.lastName,
        emailVerifiedAt: account.emailVerifiedAt ?? null,
      });
      const before = snapshot();
      const valuesBefore = accountValues(account);
      const { patch } = input;
      if (patch.email !== undefined) {
        const nextEmail = normalizeEmailAddress(patch.email);
        if (nextEmail !== account.email) {
          const taken = await em.findOne(CustomerAccount, { email: nextEmail, deletedAt: null });
          if (taken && taken.id !== account.id) {
            throw new HttpError(409, ERROR_CODES.EMAIL_ALREADY_REGISTERED, 'That email is already used by another account.');
          }
          account.email = nextEmail;
          account.emailVerifiedAt = null;
          // Open reset links were sent to the address the account no longer has.
          await retireResetTokens(em, account.id);
        }
      }
      if (patch.firstName !== undefined) account.firstName = patch.firstName;
      if (patch.lastName !== undefined) account.lastName = patch.lastName;
      await em.flush();
      changedFields = changedKeys(before, snapshot());
      if (changedFields.length === 0) return { result: account, skipAudit: true };
      const kept = await recordAccountValueChange(em, account.id, valuesBefore, accountValues(account));
      return { result: account, before: null, after: { changedFields, ...kept } };
    },
  };
}

/**
 * `customer_account.email_verified` — idempotent: a retried verification keeps
 * the first timestamp and records nothing, since an entry per retry would say a
 * change happened that did not. Any account, removed ones included, as before.
 *
 * The stamp that was set announces `customer_account.email_verified.v1`, ids
 * only, once the root write has committed; a retry announces nothing.
 *
 * `toResult` maps the stamped account to what the caller receives: the account
 * itself for `customerAccountCommandPort.markEmailVerified`, the published
 * result for the child Command of `customerAccountMemberCommandPort` (#2128).
 */
export function makeMarkCustomerAccountEmailVerifiedCommand<TResult>(
  input: {
    readonly customerAccountId: string;
    readonly verifiedAt: Date;
    /** The address that was proven; the account must still have it. Absent: whatever it has. */
    readonly expectedEmail?: string;
  },
  toResult: (account: CustomerAccount, alreadyVerified: boolean) => TResult,
): Command<TResult> {
  // Set by `run` when it set the stamp; the bus calls `event` after it.
  let verified: CustomerAccountEmailVerifiedEventV1 | null = null;
  return {
    action: 'customer_account.email_verified',
    objectType: 'customer_account',
    objectId: input.customerAccountId,
    event: () => (verified ? { eventName: CUSTOMER_ACCOUNT_EMAIL_VERIFIED_EVENT, payload: verified } : undefined),
    run: async ({ em }) => {
      const account = isUuidShape(input.customerAccountId)
        ? await em.findOne(CustomerAccount, { id: input.customerAccountId }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true })
        : null;
      if (!account) throw accountNotFound();
      if (input.expectedEmail !== undefined && account.email !== input.expectedEmail) {
        throw new HttpError(400, ERROR_CODES.TOKEN_INVALID_OR_EXPIRED, 'The account has another e-mail address now.');
      }
      if (account.emailVerifiedAt) return { result: toResult(account, true), skipAudit: true };
      account.emailVerifiedAt = input.verifiedAt;
      await em.flush();
      verified = {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        customerAccountId: account.id,
        organizationId: account.organizationId,
      };
      return {
        result: toResult(account, false),
        before: { emailVerifiedAt: null },
        after: { emailVerifiedAt: input.verifiedAt.toISOString() },
      };
    },
  };
}
