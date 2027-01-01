import { randomUUID } from 'node:crypto';
import { LockMode } from '@mikro-orm/core';
import type { CommunicationConsentProofLookupReason } from '@endora-commerce/contracts';
import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { CustomerCommunicationConsentProof } from '../entities/customer-communication-consent-proof.entity.js';

/** What a lookup found, as its audit entry keeps it. */
export interface ConsentProofLookupFacts {
  readonly reason: CommunicationConsentProofLookupReason;
  readonly searchedBy: 'address' | 'order';
  /** The orders the number names; for a search by order only. */
  readonly orderIds?: readonly string[];
  readonly proofIds: readonly string[];
  /** Issue #3755 — how many of the proofs found are an account's, and how many a newsletter subscriber's. */
  readonly counts: { readonly account: number; readonly newsletter: number };
  readonly truncated: boolean;
  readonly unreadable: number;
}

/**
 * `communication_consent_proof.lookup`: the record that an administrator looked proofs up
 * (`specs/215-product-reviews/contracts/consent-proofs.md` §4.1). It writes nothing else, and the lookup is
 * answered only once it has committed. The address and the number searched for are never in it.
 */
export function makeRecordConsentProofLookupCommand(facts: ConsentProofLookupFacts): Command<void> {
  return {
    action: 'communication_consent_proof.lookup',
    objectType: 'communication_consent_proof_lookup',
    objectId: randomUUID(),
    run: async () => ({
      result: undefined,
      before: null,
      after: {
        reason: facts.reason,
        searchedBy: facts.searchedBy,
        ...(facts.orderIds === undefined ? {} : { orderIds: [...facts.orderIds].sort() }),
        proofIds: [...facts.proofIds].sort(),
        counts: { account: facts.counts.account, newsletter: facts.counts.newsletter },
        truncated: facts.truncated,
        unreadable: facts.unreadable,
      },
    }),
  };
}

export const EXPIRE_CONSENT_PROOF_ACTION = 'communication_consent_proof.expired';

/**
 * `communication_consent_proof.expired`: deletes one proof whose time has passed. A declared erasure (the
 * manifest's `erasureActions`), so that a deployment's catch-all `admit` does not hold it. A proof that is
 * gone or not due writes nothing.
 */
export function makeExpireConsentProofCommand(input: {
  readonly proofId: string;
  readonly now: Date;
  readonly erasure?: ErasureGrant | undefined;
}): Command<boolean> {
  return {
    action: EXPIRE_CONSENT_PROOF_ACTION,
    objectType: 'customer_communication_consent_proof',
    objectId: input.proofId,
    ...(input.erasure === undefined ? {} : { erasure: input.erasure }),
    run: async ({ em }) => {
      const proof = await em.findOne(
        CustomerCommunicationConsentProof,
        { id: input.proofId, deleteAfter: { $lte: input.now } },
        { lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      if (proof === null) return { result: false, skipAudit: true };
      const before = {
        purposeCode: proof.purposeCode,
        endedAt: proof.endedAt.toISOString(),
        lastEmailAt: proof.lastEmailAt?.toISOString() ?? null,
        deleteAfter: proof.deleteAfter.toISOString(),
      };
      em.remove(proof);
      await em.flush();
      return { result: true, before, after: null };
    },
  };
}
