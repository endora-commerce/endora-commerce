import type { EntityManager } from '@mikro-orm/postgresql';
import { CustomerCommunicationConsent } from '../entities/customer-communication-consent.entity.js';
import { CustomerCommunicationConsentProof } from '../entities/customer-communication-consent-proof.entity.js';
import type { ConsentProofAddressCodec } from './consent-proof-address-codec.js';
import { consentProofDeleteAfter } from './consent-proof-retention.js';

/**
 * Moves an account's consents to the proof archive, on the transaction of its anonymisation
 * (`specs/215-product-reviews/contracts/consent-proofs.md` §2). The caller holds the account's row lock, which
 * a grant takes too. A consent nobody withdrew ends here. Answers how many were moved.
 */
export async function archiveConsents(
  em: EntityManager,
  account: { readonly id: string; readonly address: string; readonly anonymizedAt: Date },
  codec: ConsentProofAddressCodec | null,
): Promise<number> {
  // command-coverage-ignore: runs inside the anonymisation Command, on its transaction, which writes the one
  // audit entry; it has no other caller.
  const consents = await em.find(CustomerCommunicationConsent, { customerAccountId: account.id });
  for (const consent of consents) {
    const endedAt = consent.withdrawnAt ?? account.anonymizedAt;
    em.persist(
      Object.assign(new CustomerCommunicationConsentProof(), {
        id: consent.id,
        purposeCode: consent.purposeCode,
        salesChannelId: consent.salesChannelId,
        grantedAt: consent.grantedAt,
        source: consent.source,
        language: consent.language,
        senderName: consent.senderName,
        text: consent.text,
        notice: consent.notice,
        privacyPolicyUrl: consent.privacyPolicyUrl,
        provenanceKind: consent.provenanceKind ?? null,
        provenanceId: consent.provenanceId ?? null,
        endedAt,
        ending: consent.withdrawalSource ?? 'anonymized',
        lastEmailAt: consent.lastEmailAt ?? null,
        addressEnvelope: codec?.seal(account.address, consent.id) ?? null,
        archivedAt: account.anonymizedAt,
        deleteAfter: consentProofDeleteAfter(endedAt, consent.lastEmailAt ?? null),
      }),
    );
  }
  await em.flush();
  await em.nativeDelete(CustomerCommunicationConsent, { customerAccountId: account.id });
  return consents.length;
}
