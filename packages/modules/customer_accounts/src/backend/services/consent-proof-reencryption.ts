import type { EntityManager } from '@mikro-orm/postgresql';
import type { SecretReencryptionStore } from '@endora-commerce/contracts';
import { reencryptInBatches } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { CustomerCommunicationConsentProof } from '../entities/customer-communication-consent-proof.entity.js';
import type { ConsentProofAddressCodec } from './consent-proof-address-codec.js';

/** The addresses of the proof archive, for `settings reencrypt-secrets` (issue #3020). */
export function createConsentProofReencryptionStore(deps: {
  readonly emFactory: () => EntityManager;
  readonly codec: () => ConsentProofAddressCodec | null;
}): SecretReencryptionStore {
  return {
    contributorModuleId: 'customer_accounts',
    subject: 'e-mail addresses of consent proofs',
    reencrypt: ({ dryRun, batchSize }) =>
      withSystemScope('customer_accounts: re-encrypt the addresses of consent proofs', async () => {
        const codec = deps.codec();
        if (codec === null) throw new Error('SETTINGS_SECRET_ENCRYPTION_KEY is not set.');
        const em = deps.emFactory();
        const unreadable: string[] = [];
        // command-coverage-ignore: re-encrypting an address under the current key changes no proof; it is a
        // maintenance pass run from the operator CLI after a key change.
        const counts = await reencryptInBatches<CustomerCommunicationConsentProof>({
          dryRun,
          batchSize,
          loadBatch: (afterId, limit) =>
            em.find(
              CustomerCommunicationConsentProof,
              { addressEnvelope: { $ne: null }, ...(afterId === null ? {} : { id: { $gt: afterId } }) },
              { orderBy: { id: 'asc' }, limit },
            ),
          reencrypt: (proof, apply) => {
            const result = codec.reencrypt(proof.addressEnvelope, proof.id);
            if (result.verdict === 'unreadable') unreadable.push(`consent proof ${proof.id}: ${result.reason}`);
            else if (result.verdict === 'reencrypted' && apply) proof.addressEnvelope = result.value;
            return result.verdict;
          },
          commitBatch: async () => {
            await em.flush();
            em.clear();
          },
        });
        return { keyId: codec.keyId, counts, unreadable };
      }),
  };
}
