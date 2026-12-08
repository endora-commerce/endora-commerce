/**
 * `mfa reencrypt-secrets` — re-encrypt every stored second-factor secret under
 * the current `MFA_SECRET_ENCRYPTION_KEY`.
 *
 * Usage, from the root of an instance (in a checkout of this repository,
 * `pnpm --filter backend run cli -- mfa reencrypt-secrets`):
 *   pnpm run cli mfa reencrypt-secrets --dry-run
 *   pnpm run cli mfa reencrypt-secrets
 *
 * Run after changing the key: set the new key, move the old one to
 * `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS`, restart, run this, and remove the
 * previous key once it reports no unreadable value. It reads the keys from the
 * environment the way the module does, and exits 1 when a stored secret is
 * unreadable with them.
 */
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ModuleCliCommandContext } from '@endora-commerce/contracts';
import {
  formatReencryptionReport,
  parseReencryptionArgs,
  type ModuleContext,
} from '@endora-commerce/platform/kernel';
import { SecretCipher, mfaKeysFromEnvironment } from '../services/secret-cipher.js';
import { reencryptMfaSecrets } from '../services/secret-reencryption.js';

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
  const keys = mfaKeysFromEnvironment();
  if (!keys.current) {
    err('MFA_SECRET_ENCRYPTION_KEY is not set: there is no current key to re-encrypt under.');
    return 1;
  }
  const cipher = new SecretCipher(keys.current, keys.previous);
  const outcome = await reencryptMfaSecrets(ctx.cradle<ReencryptCradle>().emFactory(), cipher, args);
  for (const line of formatReencryptionReport({
    subject: 'second-factor secrets',
    keyId: cipher.currentKeyId,
    dryRun: args.dryRun,
    counts: outcome.counts,
    unreadable: outcome.unreadable,
  })) {
    out(line);
  }
  return outcome.counts.unreadable > 0 ? 1 : 0;
}
