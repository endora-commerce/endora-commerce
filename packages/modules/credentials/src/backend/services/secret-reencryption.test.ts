import { randomBytes } from 'crypto';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { EncryptionKeyRing } from '@endora-commerce/platform/kernel';
import { decryptSecretValue, encryptSecretValue, secretValueKeyId } from './secret-value-codec.js';
import { reencryptCredentialSecrets } from './secret-reencryption.js';

/**
 * Re-encrypting every secret field of every stored credential configuration
 * under the current key, against an in-memory stand-in for the
 * `EntityManager` calls it makes.
 */

const OLD_KEY = randomBytes(32).toString('base64');
const NEW_KEY = randomBytes(32).toString('base64');
const STRAY_KEY = randomBytes(32).toString('base64');

interface Row {
  id: string;
  code: string;
  values: Record<string, unknown>;
}

function fakeEm(rows: Row[]) {
  let flushes = 0;
  const em = {
    find: async (_e: unknown, where: { id?: { $gt: string } }, options: { limit?: number } = {}) => {
      const after = where.id?.$gt;
      const found = rows
        .filter((r) => after === undefined || r.id > after)
        .sort((a, b) => a.id.localeCompare(b.id));
      return options.limit === undefined ? found : found.slice(0, options.limit);
    },
    flush: async () => {
      flushes += 1;
    },
    clear: () => undefined,
  };
  return { em: em as unknown as EntityManager, flushes: () => flushes };
}

const at = (configurationId: string, field: string) => ({ configurationId, field });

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

function seed(): Row[] {
  return [
    {
      id: 'c1',
      code: 'llm_main',
      values: { apiKey: encryptSecretValue('sk-old', at('c1', 'apiKey'), OLD_KEY), model: 'm' },
    },
    {
      id: 'c2',
      code: 'mail',
      values: {
        password: encryptSecretValue('pw-new', at('c2', 'password'), NEW_KEY),
        token: encryptSecretValue('tk-stray', at('c2', 'token'), STRAY_KEY),
        host: 'smtp.example.com',
      },
    },
  ];
}

const OPTIONS = { secretEncryptionKey: NEW_KEY, previousSecretEncryptionKeys: [OLD_KEY] };

describe('reencryptCredentialSecrets', () => {
  it('re-encrypts every secret field under the current key and reports the counts', async () => {
    const rows = seed();
    const { em } = fakeEm(rows);
    const outcome = await reencryptCredentialSecrets(em, { ...OPTIONS, dryRun: false, batchSize: 1 });
    expect(outcome.counts).toEqual({ reencrypted: 1, alreadyCurrent: 1, unreadable: 1 });
    expect(outcome.unreadable).toEqual([expect.stringContaining('mail')]);
    expect(decryptSecretValue(rows[0]!.values['apiKey'], at('c1', 'apiKey'), NEW_KEY, [])).toBe('sk-old');
    expect(secretValueKeyId(rows[0]!.values['apiKey'])).toBe(
      encryptSecretValue('x', at('c1', 'apiKey'), NEW_KEY).kid,
    );
    expect(rows[0]!.values['model']).toBe('m');
    expect(rows[1]!.values['host']).toBe('smtp.example.com');
  });

  it('is idempotent: a second run finds every readable field current', async () => {
    const rows = seed();
    const { em } = fakeEm(rows);
    await reencryptCredentialSecrets(em, { ...OPTIONS, dryRun: false, batchSize: 1 });
    const second = await reencryptCredentialSecrets(em, { ...OPTIONS, dryRun: false, batchSize: 1 });
    expect(second.counts).toEqual({ reencrypted: 0, alreadyCurrent: 2, unreadable: 1 });
  });

  it('a dry run reports the same counts and writes nothing', async () => {
    const rows = seed();
    const before = JSON.stringify(rows);
    const { em, flushes } = fakeEm(rows);
    const outcome = await reencryptCredentialSecrets(em, { ...OPTIONS, dryRun: true, batchSize: 1 });
    expect(outcome.counts).toEqual({ reencrypted: 1, alreadyCurrent: 1, unreadable: 1 });
    expect(JSON.stringify(rows)).toBe(before);
    expect(flushes()).toBe(0);
  });

  it('moves previous-format fields to the bound format, and a second run moves none', async () => {
    const rows: Row[] = [
      {
        id: 'c1',
        code: 'llm_main',
        values: { apiKey: previousFormat('sk-current', NEW_KEY), model: 'm' },
      },
      { id: 'c2', code: 'mail', values: { password: previousFormat('pw-old', OLD_KEY) } },
    ];
    const { em } = fakeEm(rows);
    const first = await reencryptCredentialSecrets(em, { ...OPTIONS, dryRun: false, batchSize: 1 });
    expect(first.counts).toEqual({ reencrypted: 2, alreadyCurrent: 0, unreadable: 0 });
    expect(rows[0]!.values['apiKey']).toMatchObject({ v: 2 });
    expect(rows[1]!.values['password']).toMatchObject({ v: 2 });
    expect(decryptSecretValue(rows[0]!.values['apiKey'], at('c1', 'apiKey'), NEW_KEY)).toBe('sk-current');
    expect(decryptSecretValue(rows[1]!.values['password'], at('c2', 'password'), NEW_KEY)).toBe('pw-old');
    expect(() => decryptSecretValue(rows[0]!.values['apiKey'], at('c2', 'apiKey'), NEW_KEY)).toThrow();

    const second = await reencryptCredentialSecrets(em, { ...OPTIONS, dryRun: false, batchSize: 1 });
    expect(second.counts).toEqual({ reencrypted: 0, alreadyCurrent: 2, unreadable: 0 });
  });

  it('reports a field moved from another configuration as unreadable and leaves it as stored', async () => {
    const moved = encryptSecretValue('sk-elsewhere', at('c2', 'apiKey'), OLD_KEY);
    const rows: Row[] = [{ id: 'c1', code: 'llm_main', values: { apiKey: moved } }];
    const { em } = fakeEm(rows);
    const outcome = await reencryptCredentialSecrets(em, { ...OPTIONS, dryRun: false, batchSize: 1 });
    expect(outcome.counts).toEqual({ reencrypted: 0, alreadyCurrent: 0, unreadable: 1 });
    expect(outcome.unreadable).toEqual([expect.stringContaining('configuration llm_main (field apiKey)')]);
    expect(rows[0]!.values['apiKey']).toBe(moved);
  });

  it('reports a field it cannot bind as unreadable and carries on with the next rows', async () => {
    const rows: Row[] = [
      { id: 'c1', code: 'odd', values: { '': previousFormat('sk-odd', NEW_KEY) } },
      { id: 'c2', code: 'mail', values: { password: previousFormat('pw', NEW_KEY) } },
    ];
    const { em } = fakeEm(rows);
    const outcome = await reencryptCredentialSecrets(em, { ...OPTIONS, dryRun: false, batchSize: 1 });
    expect(outcome.counts).toEqual({ reencrypted: 1, alreadyCurrent: 0, unreadable: 1 });
    expect(outcome.unreadable).toEqual([
      'configuration odd (field ): its location cannot be bound: A credential field key must be non-empty.',
    ]);
    expect(rows[0]!.values['']).toMatchObject({ v: 1 });
    expect(rows[1]!.values['password']).toMatchObject({ v: 2 });
  });
});
