/**
 * `credentials reencrypt-secrets` — the former name of `settings reencrypt-secrets`,
 * which covers the secret credential fields too. Kept for one release (issue #3721): it says
 * so, runs that command with the arguments it was given and answers its exit code.
 */
import type { ModuleCliCommandContext, SecretReencryptionCommandPort } from '@endora-commerce/contracts';
import { lazyPort, type ModuleContext } from '@endora-commerce/platform/kernel';

export async function reencryptSecrets({
  ctx,
  argv,
  out,
  err,
}: ModuleCliCommandContext<ModuleContext>): Promise<number> {
  err(
    '`credentials reencrypt-secrets` runs `settings reencrypt-secrets`, which re-encrypts every value stored under ' +
      'SETTINGS_SECRET_ENCRYPTION_KEY. Use that command: this one will be removed in the next release.',
  );
  return lazyPort<SecretReencryptionCommandPort>(ctx, 'secretReencryptionCommand').run({ argv, out, err });
}
