/**
 * `product_feeds reencrypt-secrets` — re-encrypt every stored feed token under
 * the current `SETTINGS_SECRET_ENCRYPTION_KEY`.
 *
 * Usage, from the root of an instance (in a checkout of this repository,
 * `pnpm --filter backend run cli -- product_feeds reencrypt-secrets`):
 *   pnpm run cli product_feeds reencrypt-secrets --dry-run
 *   pnpm run cli product_feeds reencrypt-secrets
 *
 * Run after changing the key, beside `settings reencrypt-secrets` and
 * `credentials reencrypt-secrets`, which store values under the same key.
 * Exits 1 when a stored token is unreadable with the configured keys; such a
 * feed's link is shown masked until its token is rotated.
 */
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ModuleCliCommandContext } from '@endora-commerce/contracts';
import {
  formatReencryptionReport,
  parseEncryptionKeyList,
  parseReencryptionArgs,
  type ModuleContext,
} from '@endora-commerce/platform/kernel';
import { reencryptFeedTokens } from '../services/token-reencryption.js';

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
  const outcome = await reencryptFeedTokens(ctx.cradle<ReencryptCradle>().emFactory(), {
    tokenEncryptionKey: key,
    previousTokenEncryptionKeys: parseEncryptionKeyList(
      process.env['SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS'],
    ),
    dryRun: args.dryRun,
    batchSize: args.batchSize,
  });
  for (const line of formatReencryptionReport({
    subject: 'feed tokens',
    keyId: outcome.keyId,
    dryRun: args.dryRun,
    counts: outcome.counts,
    unreadable: outcome.unreadable,
  })) {
    out(line);
  }
  return outcome.counts.unreadable > 0 ? 1 : 0;
}
