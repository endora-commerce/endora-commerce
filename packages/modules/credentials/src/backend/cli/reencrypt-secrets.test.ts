import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModuleCliCommandContext } from '@endora-commerce/contracts';
import { EncryptionKeyRing, type ModuleContext } from '@endora-commerce/platform/kernel';
import { encryptSecretValue } from '../services/secret-value-codec.js';
import { reencryptSecrets } from './reencrypt-secrets.js';

const OLD_KEY = randomBytes(32).toString('base64');
const NEW_KEY = randomBytes(32).toString('base64');
const HERE = { configurationId: 'c1', field: 'apiKey' } as const;

const keyIdOf = (key: string) =>
  EncryptionKeyRing.create({ variable: 'SETTINGS_SECRET_ENCRYPTION_KEY', current: key }).currentKeyId;

/** An envelope as the writer before 0.115.0 produced it: `v: 1`, bound to no location. */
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

async function run(argv: string[], apiKey: unknown = encryptSecretValue('sk', HERE, OLD_KEY)) {
  const out: string[] = [];
  const err: string[] = [];
  const rows = [{ id: 'c1', code: 'llm_main', values: { apiKey, model: 'm' } as Record<string, unknown> }];
  let flushes = 0;
  const ctx = {
    cradle: () => ({
      emFactory: () => ({
        find: async (_entity: unknown, where: { id?: { $gt: string } }) =>
          where.id === undefined ? rows : [],
        flush: async () => {
          flushes += 1;
        },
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
  return { code, out, err, rows, flushes: () => flushes };
}

describe('credentials reencrypt-secrets', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('refuses to run without the current key, exiting 1', async () => {
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY', '');
    const result = await run([]);
    expect(result.code).toBe(1);
    expect(result.err.join('\n')).toContain('SETTINGS_SECRET_ENCRYPTION_KEY');
  });

  it('refuses an unknown argument, exiting 1', async () => {
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY', NEW_KEY);
    const result = await run(['--no-such-flag']);
    expect(result.code).toBe(1);
  });

  it('re-encrypts under the current key and exits 0', async () => {
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY', NEW_KEY);
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS', OLD_KEY);
    const result = await run([]);
    expect(result.code).toBe(0);
    expect(result.out.join('\n')).toMatch(/re-encrypted:\s+1/);
    expect(result.rows[0]!.values['apiKey']).toMatchObject({ v: 2, kid: keyIdOf(NEW_KEY) });
  });

  it('a dry run writes nothing and exits 0', async () => {
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY', NEW_KEY);
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS', OLD_KEY);
    const result = await run(['--dry-run']);
    expect(result.code).toBe(0);
    expect(result.flushes()).toBe(0);
    expect((result.rows[0]!.values['apiKey'] as { kid?: string }).kid).toBe(keyIdOf(OLD_KEY));
  });

  it('moves a value in the previous format under the current key, and a second run moves none', async () => {
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY', NEW_KEY);
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS', '');
    const first = await run([], previousFormat('sk', NEW_KEY));
    expect(first.code).toBe(0);
    expect(first.out.join('\n')).toMatch(/re-encrypted:\s+1/);
    const upgraded = first.rows[0]!.values['apiKey'];
    expect(upgraded).toMatchObject({ v: 2, kid: keyIdOf(NEW_KEY) });

    const second = await run([], upgraded);
    expect(second.code).toBe(0);
    expect(second.out.join('\n')).toMatch(/re-encrypted:\s+0/);
  });

  it('exits 1 when a stored field is unreadable with the configured keys', async () => {
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY', NEW_KEY);
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS', '');
    const result = await run([], encryptSecretValue('sk', HERE, OLD_KEY));
    expect(result.code).toBe(1);
    expect(result.out.join('\n')).toContain('configuration llm_main (field apiKey)');
  });
});
