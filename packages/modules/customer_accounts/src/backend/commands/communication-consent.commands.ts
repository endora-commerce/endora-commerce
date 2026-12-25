import { LockMode } from '@mikro-orm/core';
import {
  ERROR_CODES,
  type CommunicationConsentGrantInput,
  type CommunicationConsentWithdrawalSource,
  type CommunicationConsentWording,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { CustomerCommunicationConsent } from '../entities/customer-communication-consent.entity.js';

/**
 * The writes of the communication-consent register
 * (`specs/215-product-reviews/contracts/communication-consents.md` §5). Their audit state holds codes and
 * ids only (`specs/conventions/audit-state.md`): never the text, its hash, the link's token, the language
 * the customer reads or the account. So the account's anonymisation finds nothing in them to erase.
 */

const OBJECT_TYPE = 'customer_communication_consent';

/**
 * `communication_consent.grant` — stores one consent, with the text as proof. The caller has compared
 * the text with the one the customer saw.
 *
 * The consent it finds is locked and read again, as a withdrawal does: one that is being withdrawn at the
 * same moment keeps how that was done, because it is the proof.
 *
 * The account's row is locked first, so two grants at once make one consent, and a grant and the
 * account's anonymisation exclude each other: nothing is granted on an account that is being erased. A
 * grant while one is active writes nothing and answers the active one. One that was given to the sender's
 * former legal name is ended and stays as the proof; the new one takes its place.
 */
export function makeGrantCommunicationConsentCommand(
  consentId: string,
  input: CommunicationConsentGrantInput & CommunicationConsentWording & { readonly senderName: string },
): Command<CustomerCommunicationConsent> {
  return {
    action: 'communication_consent.grant',
    objectType: OBJECT_TYPE,
    objectId: consentId,
    run: async ({ em }) => {
      const account = await em.findOne(
        CustomerAccount,
        { id: input.customerAccountId, deletedAt: null, anonymizedAt: null },
        { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true },
      );
      if (!account) throw new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
      const active = await em.findOne(
        CustomerCommunicationConsent,
        {
          customerAccountId: input.customerAccountId,
          purposeCode: input.purposeCode,
          salesChannelId: input.salesChannelId,
          withdrawnAt: null,
        },
        { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true },
      );
      if (active?.senderName === input.senderName) return { result: active, skipAudit: true };

      const now = new Date();
      if (active) {
        active.withdrawnAt = now;
        active.withdrawalSource = 'sender_changed';
        // Before the new row: the index allows one that is not withdrawn.
        await em.flush();
      }
      const row = em.create(CustomerCommunicationConsent, {
        id: consentId,
        customerAccountId: input.customerAccountId,
        purposeCode: input.purposeCode,
        grantedAt: now,
        source: input.source,
        salesChannelId: input.salesChannelId,
        provenanceKind: input.provenance?.kind ?? null,
        provenanceId: input.provenance?.id ?? null,
        language: input.language,
        text: input.text,
        senderName: input.senderName,
        notice: input.notice,
        privacyPolicyUrl: input.privacyPolicyUrl,
        textHash: input.textHash,
        createdAt: now,
      });
      em.persist(row);
      await em.flush();
      return {
        result: row,
        before: null,
        after: {
          purposeCode: row.purposeCode,
          source: row.source,
          salesChannelId: row.salesChannelId,
          provenanceKind: row.provenanceKind,
          ...(active ? { replacedConsentId: active.id } : {}),
        },
      };
    },
  };
}

/**
 * `communication_consent.withdraw` — ends one consent. The row is locked and read again: one that was
 * withdrawn meanwhile, or went with its account, writes nothing.
 */
export function makeWithdrawCommunicationConsentCommand(
  consentId: string,
  source: CommunicationConsentWithdrawalSource,
): Command<void> {
  return {
    action: 'communication_consent.withdraw',
    objectType: OBJECT_TYPE,
    objectId: consentId,
    run: async ({ em }) => {
      const row = await em.findOne(
        CustomerCommunicationConsent,
        { id: consentId, withdrawnAt: null },
        { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true },
      );
      if (!row) return { result: undefined, skipAudit: true };
      row.withdrawnAt = new Date();
      row.withdrawalSource = source;
      await em.flush();
      return { result: undefined, before: null, after: { purposeCode: row.purposeCode, withdrawalSource: source } };
    },
  };
}

/**
 * `communication_consent.email_sent` — the time of the last e-mail sent under one consent, one that has ended
 * since included. No audit entry:
 * the column is the record, and the module that sends keeps its own of each e-mail.
 */
export function makeRecordConsentEmailCommand(consentId: string): Command<void> {
  return {
    action: 'communication_consent.email_sent',
    objectType: OBJECT_TYPE,
    objectId: consentId,
    run: async ({ em }) => {
      await em.nativeUpdate(CustomerCommunicationConsent, { id: consentId }, { lastEmailAt: new Date() });
      return { result: undefined, skipAudit: true };
    },
  };
}
