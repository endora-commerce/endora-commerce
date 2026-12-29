import type { EntityManager } from '@mikro-orm/postgresql';
import type { SecretReencryptionStore } from '@endora-commerce/contracts';
import {
  parseEncryptionKeyList,
  reencryptInBatches,
  type ReencryptionCounts,
  type ReencryptionVerdict,
} from '@endora-commerce/platform/kernel';
import { CredentialConfiguration } from '../entities/credential-configuration.entity.js';
import { credentialsSecretKeyRing, reencryptSecretValue } from './secret-value-codec.js';

/**
 * Re-encrypt every secret field of every stored credential configuration under
 * the current `SETTINGS_SECRET_ENCRYPTION_KEY`, reading fields written under a
 * key in `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`. What `settings
 * reencrypt-secrets` runs for this module.
 *
 * A secret field is recognised by its stored shape — an envelope — so the
 * walk needs no type registry and reaches configurations whose type is not
 * registered in this process. `credential_configurations` is a global table,
 * walked in id order one batch at a time; each batch is flushed and cleared
 * before the next loads. A field already in the current format (`v: 2`, bound
 * to its configuration and field) under the current key is left alone, so a
 * second run re-encrypts nothing; a `v: 1` field is moved to `v: 2` even under
 * the current key. A field no configured key opens at its location, or whose
 * re-encryption does not read back, is counted and left as stored. Non-secret
 * fields are never touched.
 */
export interface CredentialSecretReencryptionOptions {
  readonly secretEncryptionKey: string | undefined;
  readonly previousSecretEncryptionKeys?: string | readonly string[] | undefined;
  readonly dryRun: boolean;
  readonly batchSize?: number | undefined;
}

export interface CredentialSecretReencryptionOutcome {
  readonly keyId: string;
  readonly counts: ReencryptionCounts;
  readonly unreadable: readonly string[];
}

export async function reencryptCredentialSecrets(
  em: EntityManager,
  options: CredentialSecretReencryptionOptions,
): Promise<CredentialSecretReencryptionOutcome> {
  const ring = credentialsSecretKeyRing(
    options.secretEncryptionKey,
    options.previousSecretEncryptionKeys ?? [],
  );
  const unreadable: string[] = [];
  // command-coverage-ignore: re-encrypting a stored field under the current key
  // changes no value an operator set; it is a maintenance pass run from the
  // operator CLI after a key change.
  const counts = await reencryptInBatches<CredentialConfiguration>({
    dryRun: options.dryRun,
    batchSize: options.batchSize,
    loadBatch: (afterId, limit) =>
      em.find(
        CredentialConfiguration,
        afterId === null ? {} : { id: { $gt: afterId } },
        { orderBy: { id: 'asc' }, limit },
      ),
    reencrypt: (row, apply) => {
      const verdicts: ReencryptionVerdict[] = [];
      let next: Record<string, unknown> | null = null;
      for (const [field, stored] of Object.entries(row.values)) {
        const result = reencryptSecretValue(stored, { configurationId: row.id, field }, ring);
        verdicts.push(result.verdict);
        if (result.verdict === 'unreadable') {
          unreadable.push(`configuration ${row.code} (field ${field}): ${result.reason}`);
        } else if (result.verdict === 'reencrypted') {
          next ??= { ...row.values };
          next[field] = result.value;
        }
      }
      // A new object rather than a mutation, so the unit of work sees the JSON
      // column change.
      if (apply && next) row.values = next;
      return verdicts;
    },
    commitBatch: async () => {
      await em.flush();
      em.clear();
    },
  });
  return { keyId: ring.currentKeyId, counts, unreadable };
}

/** The secret fields of credential configurations, for `settings reencrypt-secrets` (issue #3721). */
export function createCredentialReencryptionStore(emFactory: () => EntityManager): SecretReencryptionStore {
  return {
    contributorModuleId: 'credentials',
    subject: 'secret credential fields',
    reencrypt: ({ dryRun, batchSize }) =>
      reencryptCredentialSecrets(emFactory(), {
        secretEncryptionKey: process.env['SETTINGS_SECRET_ENCRYPTION_KEY'],
        previousSecretEncryptionKeys: parseEncryptionKeyList(process.env['SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS']),
        dryRun,
        batchSize,
      }),
  };
}
