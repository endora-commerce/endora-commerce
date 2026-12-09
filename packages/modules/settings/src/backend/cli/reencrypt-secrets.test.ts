import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModuleCliCommandContext } from '@endora-commerce/contracts';
import { encryptSecretValue, type ModuleContext } from '@endora-commerce/platform/kernel';
import { reencryptSecrets } from './reencrypt-secrets.js';

const OLD_KEY = randomBytes(32).toString('base64');
const NEW_KEY = randomBytes(32).toString('base64');

async function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const settings = [
    { id: 's1', code: 'a.api_key', valueType: 'secret', globalValue: encryptSecretValue('v', OLD_KEY) },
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
    expect((result.settings[0]!.globalValue as { kid?: string }).kid).toBe(
      encryptSecretValue('x', NEW_KEY).kid,
    );
    expect(result.dropped).toEqual(['a.api_key']);
  });

  it('a dry run writes nothing', async () => {
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY', NEW_KEY);
    vi.stubEnv('SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS', OLD_KEY);
    const result = await run(['--dry-run']);
    expect(result.code).toBe(0);
    expect(result.flushes()).toBe(0);
    expect(result.dropped).toEqual([]);
    expect((result.settings[0]!.globalValue as { kid?: string }).kid).toBe(
      encryptSecretValue('x', OLD_KEY).kid,
    );
  });
});
