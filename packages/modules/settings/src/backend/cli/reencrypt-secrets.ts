/**
 * `settings reencrypt-secrets` — re-encrypt every stored `secret` setting value
 * under the current `SETTINGS_SECRET_ENCRYPTION_KEY`.
 *
 * Usage, from the root of an instance (in a checkout of this repository,
 * `pnpm --filter backend run cli -- settings reencrypt-secrets`):
 *   pnpm run cli settings reencrypt-secrets --dry-run
 *   pnpm run cli settings reencrypt-secrets
 *
 * Run after changing the key: set the new key, move the old one to
 * `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`, restart, run this (and the
 * `reencrypt-secrets` command of every other module storing values under the
 * same key), then remove the previous key once nothing is reported unreadable.
 *
 * The stores other modules register in `secretReencryptionRegistry` are covered too, each with a report of
 * its own; one whose module is switched off is named and left as it is, and the run then exits 1.
 * The cached copies of the codes it re-encrypts are dropped, through the same
 * cache the admin screen writes through.
 */
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ModuleCliCommandContext, SecretReencryptionOutcome } from '@endora-commerce/contracts';
import type { SecretReencryptionRegistry } from '../services/secret-reencryption-registry.js';
import {
  formatReencryptionReport,
  parseEncryptionKeyList,
  parseReencryptionArgs,
  reencryptSecretSettings,
  type ModuleContext,
  type SettingsCacheInvalidation,
} from '@endora-commerce/platform/kernel';

interface ReencryptCradle {
  readonly emFactory: () => EntityManager;
  readonly settingsCache: SettingsCacheInvalidation;
  readonly secretReencryptionRegistry: SecretReencryptionRegistry;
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
  const cradle = ctx.cradle<ReencryptCradle>();
  const outcome = await reencryptSecretSettings(cradle.emFactory(), {
    secretEncryptionKey: key,
    previousSecretEncryptionKeys: parseEncryptionKeyList(
      process.env['SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS'],
    ),
    dryRun: args.dryRun,
    batchSize: args.batchSize,
    cache: cradle.settingsCache,
  });
  let complete = true;
  const report = (subject: string, done: SecretReencryptionOutcome): void => {
    for (const line of formatReencryptionReport({ subject, dryRun: args.dryRun, ...done })) out(line);
    if (done.counts.unreadable > 0) complete = false;
  };
  report('secret setting values', outcome);
  const registry = cradle.secretReencryptionRegistry;
  for (const store of registry.present()) {
    report(store.subject, await store.reencrypt({ dryRun: args.dryRun, batchSize: args.batchSize }));
  }
  for (const store of registry.absent()) {
    err(
      `Stored ${store.subject} were not re-encrypted, because the module "${store.contributorModuleId}" is off. ` +
        'Keep the previous key until it is on and this command has run again.',
    );
    complete = false;
  }
  return complete ? 0 : 1;
}
