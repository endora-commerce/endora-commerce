import { randomBytes } from 'crypto';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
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

function seed(): Row[] {
  return [
    {
      id: 'c1',
      code: 'llm_main',
      values: { apiKey: encryptSecretValue('sk-old', OLD_KEY), model: 'm' },
    },
    {
      id: 'c2',
      code: 'mail',
      values: {
        password: encryptSecretValue('pw-new', NEW_KEY),
        token: encryptSecretValue('tk-stray', STRAY_KEY),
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
    expect(decryptSecretValue(rows[0]!.values['apiKey'], NEW_KEY, [])).toBe('sk-old');
    expect(secretValueKeyId(rows[0]!.values['apiKey'])).toBe(encryptSecretValue('x', NEW_KEY).kid);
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
});
