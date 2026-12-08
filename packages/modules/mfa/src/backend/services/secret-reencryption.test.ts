import { randomBytes } from 'crypto';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { SecretCipher } from './secret-cipher.js';
import { reencryptMfaSecrets } from './secret-reencryption.js';

/**
 * Re-encrypting every stored second-factor secret under the current key,
 * against an in-memory stand-in for the `EntityManager` calls it makes.
 */

const OLD_KEY = randomBytes(32).toString('base64');
const NEW_KEY = randomBytes(32).toString('base64');
const STRAY_KEY = randomBytes(32).toString('base64');

interface Row {
  id: string;
  status: string;
  secretCiphertext: Buffer;
  secretIv: Buffer;
  secretAuthTag: Buffer;
}

function row(id: string, plaintext: string, key: string): Row {
  const enc = new SecretCipher(key).encrypt(plaintext);
  return {
    id,
    status: 'active',
    secretCiphertext: enc.ciphertext,
    secretIv: enc.iv,
    secretAuthTag: enc.authTag,
  };
}

function fakeEm(rows: Row[]) {
  let flushes = 0;
  const em = {
    find: async (
      _entity: unknown,
      where: { id?: { $gt: string } },
      options: { limit?: number } = {},
    ) => {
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
    row('e1', 'SECRETUNDEROLDKE', OLD_KEY),
    row('e2', 'SECRETUNDERNEWKE', NEW_KEY),
    row('e3', 'SECRETUNDERSTRAY', STRAY_KEY),
    row('e4', 'ANOTHEROLDSECRET', OLD_KEY),
  ];
}

describe('reencryptMfaSecrets', () => {
  const cipher = new SecretCipher(NEW_KEY, [OLD_KEY]);
  const currentOnly = new SecretCipher(NEW_KEY);

  function plaintextOf(r: Row, c: SecretCipher): string {
    return c.decrypt({ ciphertext: r.secretCiphertext, iv: r.secretIv, authTag: r.secretAuthTag });
  }

  it('re-encrypts every stored secret under the current key and reports the counts', async () => {
    const rows = seed();
    const { em, flushes } = fakeEm(rows);
    const outcome = await reencryptMfaSecrets(em, cipher, { dryRun: false, batchSize: 2 });
    expect(outcome.counts).toEqual({ reencrypted: 2, alreadyCurrent: 1, unreadable: 1 });
    expect(outcome.unreadable).toEqual([expect.stringContaining('e3')]);
    expect(plaintextOf(rows[0]!, currentOnly)).toBe('SECRETUNDEROLDKE');
    expect(plaintextOf(rows[3]!, currentOnly)).toBe('ANOTHEROLDSECRET');
    expect(flushes()).toBe(2);
  });

  it('is idempotent: a second run finds every readable secret current', async () => {
    const rows = seed();
    const { em } = fakeEm(rows);
    await reencryptMfaSecrets(em, cipher, { dryRun: false, batchSize: 2 });
    const second = await reencryptMfaSecrets(em, cipher, { dryRun: false, batchSize: 2 });
    expect(second.counts).toEqual({ reencrypted: 0, alreadyCurrent: 3, unreadable: 1 });
  });

  it('a dry run reports the same counts and writes nothing', async () => {
    const rows = seed();
    const before = rows.map((r) => r.secretCiphertext.toString('hex'));
    const { em, flushes } = fakeEm(rows);
    const outcome = await reencryptMfaSecrets(em, cipher, { dryRun: true, batchSize: 2 });
    expect(outcome.counts).toEqual({ reencrypted: 2, alreadyCurrent: 1, unreadable: 1 });
    expect(rows.map((r) => r.secretCiphertext.toString('hex'))).toEqual(before);
    expect(flushes()).toBe(0);
  });
});
