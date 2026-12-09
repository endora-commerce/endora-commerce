import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModuleCliCommandContext } from '@endora-commerce/contracts';
import {
  EncryptionKeyRing,
  encryptSecretValue,
  type ModuleContext,
} from '@endora-commerce/platform/kernel';
import { reencryptSecrets } from './reencrypt-secrets.js';

const OLD_KEY = randomBytes(32).toString('base64');
const NEW_KEY = randomBytes(32).toString('base64');
const GLOBAL = { tier: 'global', settingCode: 'a.api_key' } as const;

const keyIdOf = (key: string) =>
  EncryptionKeyRing.create({ variable: 'SETTINGS_SECRET_ENCRYPTION_KEY', current: key }).currentKeyId;

/** An envelope as the writer before 0.115.0 produced it: v1, bound to no location. */
function previousFormat(plaintext: string, key: string) {
  const sealed = EncryptionKeyRing.create({
    variable: 'SETTINGS_SECRET_ENCRYPTION_KEY',
    current: key,
  }).encrypt(plaintext);
  return {
    v: 1,
    alg: 'aes-256-gcm',
    kid: sealed.keyId,
    iv: sealed.iv.toString('base64'),
    ct: sealed.ct.toString('base64'),
    tag: sealed.tag.toString('base64'),
  };
}

async function run(
  argv: string[],
  globalValue: unknown = encryptSecretValue('v', GLOBAL, OLD_KEY),
) {
  const out: string[] = [];
  const err: string[] = [];
  const settings = [
    { id: 's1', code: 'a.api_key', valueType: 'secret', globalValue },
  ];
  const dropped: string[] = [];
  let flushes = 0;
  const ctx = {
    cradle: () => ({
      emFactory: () => ({
        find: async (_entity: unknown, where: Record<string, unknown>) =>
          'valueType' in where ? settings : [],
        flush: async () => {
          flushes += 1;
        },
        clear: () => undefined,
      }),
      settingsCache: {
        invalidateAfterWrite: async (code: string) => {
          dropped.push(code);
          return 1;
        },
        invalidateAllAfterWrite: async () => 0,
      },
    }),
  } as unknown as ModuleContext;
  const context: ModuleCliCommandContext<ModuleContext> = {
    ctx,
    argv,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  };
  const code = await reencryptSecrets(context);
  return { code, out, err, settings, dropped, flushes: () => flushes };
}

describe('settings reencrypt-secrets', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('refuses to run without the current key', async () => {
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY', '');
    const result = await run([]);
    expect(result.code).toBe(1);
    expect(result.err.join('\n')).toContain('SETTINGS_SECRET_ENCRYPTION_KEY');
  });

  it('re-encrypts under the current key, drops the cached copies and prints the counts', async () => {
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY', NEW_KEY);
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS', OLD_KEY);
    const result = await run([]);
    expect(result.code).toBe(0);
    expect(result.out.join('\n')).toMatch(/re-encrypted:\s+1/);
    expect((result.settings[0]!.globalValue as { kid?: string }).kid).toBe(keyIdOf(NEW_KEY));
    expect(result.dropped).toEqual(['a.api_key']);
  });

  it('a dry run writes nothing', async () => {
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY', NEW_KEY);
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS', OLD_KEY);
    const result = await run(['--dry-run']);
    expect(result.code).toBe(0);
    expect(result.flushes()).toBe(0);
    expect(result.dropped).toEqual([]);
    expect((result.settings[0]!.globalValue as { kid?: string }).kid).toBe(keyIdOf(OLD_KEY));
  });

  it('moves a value in the previous format under the current key, and a second run moves none', async () => {
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY', NEW_KEY);
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS', '');
    const first = await run([], previousFormat('v', NEW_KEY));
    expect(first.code).toBe(0);
    expect(first.out.join('\n')).toMatch(/re-encrypted:\s+1/);
    const upgraded = first.settings[0]!.globalValue;
    expect(upgraded).toMatchObject({ v: 2, kid: keyIdOf(NEW_KEY) });

    const second = await run([], upgraded);
    expect(second.code).toBe(0);
    expect(second.out.join('\n')).toMatch(/re-encrypted:\s+0/);
  });
});
