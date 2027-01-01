import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  normalizeEmailAddress,
  type CommunicationConsentProofArchiveOutcome,
  type CommunicationConsentProofNotArchivedReason,
  type CommunicationConsentProofRecord,
} from '@endora-commerce/contracts';
import type { ConsentProofArchivePort } from '../../ports/index.js';
import { CustomerCommunicationConsent } from '../entities/customer-communication-consent.entity.js';
import { CustomerCommunicationConsentProof } from '../entities/customer-communication-consent-proof.entity.js';
import type { ConsentProofAddressCodec } from './consent-proof-address-codec.js';
import { consentProofDeleteAfter, type ConsentProofRetentionYears } from './consent-proof-retention.js';

/**
 * Moves an account's consents to the proof archive, on the transaction of its anonymisation
 * (`specs/215-product-reviews/contracts/consent-proofs.md` §2). The caller holds the account's row lock, which
 * a grant takes too; the consents are locked as well, so that an e-mail or a withdrawal recorded meanwhile is
 * in the proof. A consent nobody withdrew ends here. The key is asked for only when there is an address to
 * encrypt: one that cannot be used does not hold up an account without consents.
 */
export async function archiveConsents(
  em: EntityManager,
  account: { readonly id: string; readonly address: string; readonly anonymizedAt: Date },
  addressCodec: () => ConsentProofAddressCodec | null,
  retentionYears: ConsentProofRetentionYears,
): Promise<{ readonly count: number; readonly addressKept: boolean }> {
  // command-coverage-ignore: runs inside the anonymisation Command, on its transaction, which writes the one
  // audit entry; it has no other caller.
  const consents = await em.find(
    CustomerCommunicationConsent,
    { customerAccountId: account.id },
    { orderBy: { id: 'asc' }, lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true },
  );
  if (consents.length === 0) return { count: 0, addressKept: false };
  const years = await retentionYears();
  const codec = addressCodec();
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
        deleteAfter: consentProofDeleteAfter(endedAt, consent.lastEmailAt ?? null, years),
      }),
    );
  }
  await em.flush();
  await em.nativeDelete(CustomerCommunicationConsent, { customerAccountId: account.id });
  return { count: consents.length, addressKept: codec !== null };
}

/**
 * Issue #3755 — `consentProofArchivePort`: another module's consents, archived on the caller's transaction.
 * One statement, `insert … on conflict ("id") do nothing`: the proof's id is the consent's, so a consent
 * archived before, or by a concurrent call that committed first, is left as it is. A concurrent call that has
 * not committed yet holds this one at its row until it does.
 */
const NOTHING = { archived: 0, alreadyArchived: 0, proofs: [], latestDeleteAfter: null } as const;

export function createConsentProofArchivePort(
  addressCodec: () => ConsentProofAddressCodec | null,
  retentionYears: ConsentProofRetentionYears,
): ConsentProofArchivePort {
  /** The codec, or why there is none. A key that cannot be used is a reason here, not an error. */
  const codecOrReason = ():
    | { readonly codec: ConsentProofAddressCodec; readonly reason: null; readonly error: null }
    | { readonly codec: null; readonly reason: CommunicationConsentProofNotArchivedReason; readonly error: unknown } => {
    try {
      const codec = addressCodec();
      return codec === null ? { codec, reason: 'no_encryption_key', error: null } : { codec, reason: null, error: null };
    } catch (error) {
      return { codec: null, reason: 'encryption_key_unusable', error };
    }
  };

  return {
    canArchiveNewsletterProofs: () => codecOrReason().codec !== null,

    async archive(em, records): Promise<CommunicationConsentProofArchiveOutcome> {
      // Runs inside the caller's Command, on its transaction; that Command's audit entry records what this
      // answered.
      if (records.length === 0) return { ...NOTHING, notArchived: 0, reason: null };
      // A proof names no account (issue #3020): only an order may be referenced.
      for (const record of records) {
        const kind: string | undefined = record.reference?.kind;
        if (kind !== undefined && kind !== 'order') {
          throw new Error(`A consent proof may reference an order only, not "${kind}".`);
        }
      }
      const { codec, reason, error } = codecOrReason();
      const kept: CommunicationConsentProofRecord[] = [];
      let notArchived = 0;
      for (const record of records) {
        if (record.kind === 'account') {
          // As the anonymisation does (issue #3020): a key that is set and cannot be used refuses.
          if (reason === 'encryption_key_unusable') throw error;
          kept.push(record);
        } else if (codec === null) {
          notArchived += 1;
        } else {
          kept.push(record);
        }
      }
      if (kept.length === 0) return { ...NOTHING, notArchived, reason };
      const years = await retentionYears();
      const archivedAt = new Date();
      const rows = kept.map((record) => ({
        id: record.proofId,
        kind: record.kind,
        purposeCode: record.consentCode,
        consentType: record.kind === 'account' ? null : record.consentType,
        salesChannelId: record.salesChannelId,
        grantedAt: record.grantedAt,
        confirmedAt: record.kind === 'account' ? null : record.confirmedAt,
        source: record.source,
        language: record.language,
        senderName: record.senderName,
        text: record.text,
        textRich: record.kind === 'account' ? null : record.textRich,
        notice: record.notice,
        privacyPolicyUrl: record.privacyPolicyUrl,
        provenanceKind: record.reference?.kind ?? null,
        provenanceId: record.reference?.id ?? null,
        endedAt: record.endedAt,
        ending: record.ending,
        lastEmailAt: record.lastEmailAt,
        // Sealed as the search compares it, as the anonymisation seals an account's.
        addressEnvelope: codec?.seal(normalizeEmailAddress(record.address), record.proofId) ?? null,
        archivedAt,
        deleteAfter: consentProofDeleteAfter(record.endedAt, record.lastEmailAt, years),
      }));
      const inserted = await em
        .createQueryBuilder(CustomerCommunicationConsentProof)
        .insert(rows)
        .onConflict('id')
        .ignore()
        .execute<{ affectedRows: number }>('run');
      // As stored, so that a proof archived before answers its own date: `consentProofDeleteAfter` is the one
      // place the period is computed.
      const stored: ReadonlyArray<Pick<CustomerCommunicationConsentProof, 'id' | 'deleteAfter'>> = await em.find(
        CustomerCommunicationConsentProof,
        { id: { $in: kept.map((record) => record.proofId) } },
        { fields: ['id', 'deleteAfter'], orderBy: { id: 'asc' }, disableIdentityMap: true },
      );
      const proofs = stored.map((proof) => ({ proofId: proof.id, deleteAfter: proof.deleteAfter }));
      return {
        archived: inserted.affectedRows,
        alreadyArchived: kept.length - inserted.affectedRows,
        notArchived,
        reason: notArchived > 0 ? reason : null,
        proofs,
        latestDeleteAfter: proofs.reduce<Date | null>(
          (latest, proof) => (latest === null || proof.deleteAfter > latest ? proof.deleteAfter : latest),
          null,
        ),
      };
    },
  };
}
