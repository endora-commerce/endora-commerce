/**
 * `credentials reencrypt-secrets` — re-encrypt every stored secret credential
 * field under the current `SETTINGS_SECRET_ENCRYPTION_KEY`.
 *
 * Usage, from the root of an instance (in a checkout of this repository,
 * `pnpm --filter backend run cli -- credentials reencrypt-secrets`):
 *   pnpm run cli credentials reencrypt-secrets --dry-run
 *   pnpm run cli credentials reencrypt-secrets
 *
 * Run after changing the key, beside `settings reencrypt-secrets` and
 * `product_feeds reencrypt-secrets`, which store values under the same key.
 * Exits 1 when a stored field is unreadable with the configured keys.
 */
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ModuleCliCommandContext } from '@endora-commerce/contracts';
import {
  formatReencryptionReport,
  parseEncryptionKeyList,
  parseReencryptionArgs,
  type ModuleContext,
} from '@endora-commerce/platform/kernel';
import { reencryptCredentialSecrets } from '../services/secret-reencryption.js';

interface ReencryptCradle {
  readonly emFactory: () => EntityManager;
}

export async function reencryptSecrets({
  ctx,
  argv,
  out,
  err,
}: ModuleCliCommandContext<ModuleContext>): Promise<number> {
  const args = parseReencryptionArgs(argv);
  if ('error' in args) {
    err(args.error);
    return 1;
  }
  const key = process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] || undefined;
  if (!key) {
    err('SETTINGS_SECRET_ENCRYPTION_KEY is not set: there is no current key to re-encrypt under.');
    return 1;
  }
  const outcome = await reencryptCredentialSecrets(ctx.cradle<ReencryptCradle>().emFactory(), {
    secretEncryptionKey: key,
    previousSecretEncryptionKeys: parseEncryptionKeyList(
      process.env['SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS'],
    ),
    dryRun: args.dryRun,
    batchSize: args.batchSize,
  });
  for (const line of formatReencryptionReport({
    subject: 'secret credential fields',
    keyId: outcome.keyId,
    dryRun: args.dryRun,
    counts: outcome.counts,
    unreadable: outcome.unreadable,
  })) {
    out(line);
  }
  return outcome.counts.unreadable > 0 ? 1 : 0;
}
