import type { EntityManager } from '@mikro-orm/postgresql';
import {
  reencryptInBatches,
  unreadableReason,
  type ReencryptionCounts,
} from '@endora-commerce/platform/kernel';
import { MfaEnrolment } from '../entities/mfa-enrolment.entity.js';
import type { SecretCipher } from './secret-cipher.js';

/**
 * Re-encrypt every stored TOTP secret — pending and active enrolments alike —
 * that is not already in the current format under the current
 * `MFA_SECRET_ENCRYPTION_KEY`, reading rows written under a key in
 * `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS`, and bind each to its enrolment. The
 * body of `mfa reencrypt-secrets`.
 *
 * `mfa_enrolments` is a global table (no tenant key), walked in id order one
 * batch at a time; each batch is flushed and cleared before the next loads. A
 * row in the previous format is re-encrypted even under the current key. A
 * row already in the current format under the current key is left alone, so
 * a second run re-encrypts nothing; a row no configured key opens is counted and left as
 * stored. The plaintext never leaves this function.
 */
export interface MfaSecretReencryptionOptions {
  readonly dryRun: boolean;
  readonly batchSize?: number | undefined;
}

export interface MfaSecretReencryptionOutcome {
  readonly counts: ReencryptionCounts;
  readonly unreadable: readonly string[];
}

export async function reencryptMfaSecrets(
  em: EntityManager,
  cipher: SecretCipher,
  options: MfaSecretReencryptionOptions,
): Promise<MfaSecretReencryptionOutcome> {
  const unreadable: string[] = [];
  // command-coverage-ignore: re-encrypting a stored secret under the current key
  // changes no enrolment; it is a maintenance pass run from the operator CLI
  // after a key change, and the plaintext it would record must not be recorded.
  const counts = await reencryptInBatches<MfaEnrolment>({
    dryRun: options.dryRun,
    batchSize: options.batchSize,
    loadBatch: (afterId, limit) =>
      em.find(
        MfaEnrolment,
        afterId === null ? {} : { id: { $gt: afterId } },
        { orderBy: { id: 'asc' }, limit },
      ),
    reencrypt: (row, apply) => {
      const stored = {
        ciphertext: row.secretCiphertext,
        iv: row.secretIv,
        authTag: row.secretAuthTag,
      };
      if (cipher.isCurrent(stored)) return 'already-current';
      let plaintext: string;
      try {
        plaintext = cipher.decrypt(stored, { enrolmentId: row.id });
      } catch (err) {
        unreadable.push(`enrolment ${row.id}: ${unreadableReason(err, cipher.keyIdOf(stored))}`);
        return 'unreadable';
      }
      if (apply) {
        const next = cipher.encrypt(plaintext, { enrolmentId: row.id });
        row.secretCiphertext = next.ciphertext;
        row.secretIv = next.iv;
        row.secretAuthTag = next.authTag;
      }
      return 'reencrypted';
    },
    commitBatch: async () => {
      await em.flush();
      em.clear();
    },
  });
  return { counts, unreadable };
}
