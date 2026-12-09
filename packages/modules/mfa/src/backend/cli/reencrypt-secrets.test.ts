import { randomBytes } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModuleCliCommandContext } from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { SecretCipher } from '../services/secret-cipher.js';
import { reencryptSecrets } from './reencrypt-secrets.js';

const OLD_KEY = randomBytes(32).toString('base64');
const NEW_KEY = randomBytes(32).toString('base64');

function rows() {
  const enc = new SecretCipher(OLD_KEY).encrypt('JBSWY3DPEHPK3PXP', { enrolmentId: 'e1' });
  return [{ id: 'e1', secretCiphertext: enc.ciphertext, secretIv: enc.iv, secretAuthTag: enc.authTag }];
}

async function run(argv: string[], table = rows()) {
  const out: string[] = [];
  const err: string[] = [];
  const ctx = {
    cradle: () => ({
      emFactory: () => ({
        find: async (_e: unknown, where: { id?: { $gt: string } }) =>
          table.filter((r) => !where.id || r.id > where.id.$gt),
        flush: async () => undefined,
        clear: () => undefined,
      }),
    }),
  } as unknown as ModuleContext;
  const context: ModuleCliCommandContext<ModuleContext> = {
    ctx,
    argv,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  };
  const code = await reencryptSecrets(context);
  return { code, out, err, table };
}

describe('mfa reencrypt-secrets', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('refuses to run without the current key', async () => {
    vi.stubEnv('MFA_SECRET_ENCRYPTION_KEY', '');
    const result = await run([]);
    expect(result.code).toBe(1);
    expect(result.err.join('\n')).toContain('MFA_SECRET_ENCRYPTION_KEY');
  });

  it('re-encrypts the stored secrets under the current key and prints the counts', async () => {
    vi.stubEnv('MFA_SECRET_ENCRYPTION_KEY', NEW_KEY);
    vi.stubEnv('MFA_SECRET_ENCRYPTION_KEY_PREVIOUS', OLD_KEY);
    const result = await run([]);
    expect(result.code).toBe(0);
    expect(result.out.join('\n')).toMatch(/re-encrypted:\s+1/);
    const current = new SecretCipher(NEW_KEY);
    const [stored] = result.table;
    expect(current.isCurrent({ ciphertext: stored!.secretCiphertext, iv: stored!.secretIv, authTag: stored!.secretAuthTag })).toBe(true);
  });

  it('exits non-zero when a stored secret is unreadable with the configured keys', async () => {
    vi.stubEnv('MFA_SECRET_ENCRYPTION_KEY', NEW_KEY);
    vi.stubEnv('MFA_SECRET_ENCRYPTION_KEY_PREVIOUS', '');
    const result = await run([]);
    expect(result.code).toBe(1);
    expect(result.out.join('\n')).toMatch(/unreadable:\s+1/);
  });
});
