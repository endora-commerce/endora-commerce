import type { EntityManager } from '@mikro-orm/postgresql';
import type { SecretReencryptionStore } from '@endora-commerce/contracts';
import {
  EncryptionKeyRing,
  parseEncryptionKeyList,
  reencryptInBatches,
  type ReencryptionCounts,
} from '@endora-commerce/platform/kernel';
import { ProductFeed } from '../entities/product-feed.entity.js';
import { reencryptFeedToken } from './token-secret-codec.js';

/**
 * Re-encrypt every stored feed token under the current
 * `SETTINGS_SECRET_ENCRYPTION_KEY`, reading tokens written under a key in
 * `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`. What `settings reencrypt-secrets`
 * runs for this module.
 *
 * Unlike the codec's reader, a malformed key here is an error rather than a
 * masked display: an operator running this command needs to know. A feed with
 * no stored token (issued before tokens were stored, or on a keyless
 * deployment) is skipped. A token already in the current format (`v: 2`, bound
 * to its feed) under the current key is left alone, so a second run
 * re-encrypts nothing; a `v: 1` token is moved to `v: 2` even under the current
 * key. A token no configured key opens for its feed, or whose re-encryption
 * does not read back, is counted and left as stored. `product_feeds` is a
 * global table, walked in id order one batch at a time; each batch is flushed
 * and cleared before the next loads.
 */
export interface FeedTokenReencryptionOptions {
  readonly tokenEncryptionKey: string;
  readonly previousTokenEncryptionKeys?: string | readonly string[] | undefined;
  readonly dryRun: boolean;
  readonly batchSize?: number | undefined;
}

export interface FeedTokenReencryptionOutcome {
  readonly keyId: string;
  readonly counts: ReencryptionCounts;
  readonly unreadable: readonly string[];
}

export async function reencryptFeedTokens(
  em: EntityManager,
  options: FeedTokenReencryptionOptions,
): Promise<FeedTokenReencryptionOutcome> {
  const ring = EncryptionKeyRing.create({
    variable: 'SETTINGS_SECRET_ENCRYPTION_KEY',
    current: options.tokenEncryptionKey,
    previous: options.previousTokenEncryptionKeys ?? [],
  });
  const unreadable: string[] = [];
  // command-coverage-ignore: re-encrypting a stored token under the current key
  // changes no feed; it is a maintenance pass run from the operator CLI after a
  // key change.
  const counts = await reencryptInBatches<ProductFeed>({
    dryRun: options.dryRun,
    batchSize: options.batchSize,
    loadBatch: (afterId, limit) =>
      em.find(
        ProductFeed,
        afterId === null ? {} : { id: { $gt: afterId } },
        { orderBy: { id: 'asc' }, limit },
      ),
    reencrypt: (feed, apply) => {
      const result = reencryptFeedToken(feed.tokenSecret, { feedId: feed.id }, ring);
      if (result.verdict === 'unreadable') {
        unreadable.push(`feed "${feed.name}" (${feed.id}): ${result.reason}`);
      } else if (result.verdict === 'reencrypted' && apply) {
        feed.tokenSecret = result.value;
      }
      return result.verdict;
    },
    commitBatch: async () => {
      await em.flush();
      em.clear();
    },
  });
  return { keyId: ring.currentKeyId, counts, unreadable };
}

/** The stored tokens of product feeds, for `settings reencrypt-secrets` (issue #3721). */
export function createFeedTokenReencryptionStore(emFactory: () => EntityManager): SecretReencryptionStore {
  return {
    contributorModuleId: 'product_feeds',
    subject: 'feed tokens',
    reencrypt: ({ dryRun, batchSize }) =>
      reencryptFeedTokens(emFactory(), {
        tokenEncryptionKey: process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] ?? '',
        previousTokenEncryptionKeys: parseEncryptionKeyList(process.env['SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS']),
        dryRun,
        batchSize,
      }),
  };
}
