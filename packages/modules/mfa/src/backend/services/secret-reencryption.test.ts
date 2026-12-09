import { randomBytes } from 'crypto';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { EncryptionKeyRing } from '@endora-commerce/platform/kernel';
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
  const enc = new SecretCipher(key).encrypt(plaintext, { enrolmentId: id });
  return {
    id,
    status: 'active',
    secretCiphertext: enc.ciphertext,
    secretIv: enc.iv,
    secretAuthTag: enc.authTag,
  };
}

/** A row as the writer before 0.115.0 stored it: `v2:<kid>:`, bound to no row. */
function previousFormatRow(id: string, plaintext: string, key: string): Row {
  const sealed = EncryptionKeyRing.create({
    variable: 'MFA_SECRET_ENCRYPTION_KEY',
    current: key,
  }).encrypt(plaintext);
  return {
    id,
    status: 'active',
    secretCiphertext: Buffer.concat([Buffer.from(`v2:${sealed.keyId}:`, 'latin1'), sealed.ct]),
    secretIv: sealed.iv,
    secretAuthTag: sealed.tag,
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
    return c.decrypt(
      { ciphertext: r.secretCiphertext, iv: r.secretIv, authTag: r.secretAuthTag },
      { enrolmentId: r.id },
    );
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

  it('moves secrets in the previous format under the current key to the new one, once', async () => {
    const rows = [
      previousFormatRow('e1', 'PREVIOUSFORMATE1', NEW_KEY),
      previousFormatRow('e2', 'PREVIOUSFORMATE2', NEW_KEY),
    ];
    const { em } = fakeEm(rows);
    const first = await reencryptMfaSecrets(em, currentOnly, { dryRun: false, batchSize: 1 });
    expect(first.counts).toEqual({ reencrypted: 2, alreadyCurrent: 0, unreadable: 0 });
    for (const r of rows) expect(r.secretCiphertext.subarray(0, 3).toString('latin1')).toBe('v3:');
    expect(plaintextOf(rows[0]!, currentOnly)).toBe('PREVIOUSFORMATE1');
    expect(plaintextOf(rows[1]!, currentOnly)).toBe('PREVIOUSFORMATE2');
    expect(() => plaintextOf({ ...rows[0]!, id: 'e2' }, currentOnly)).toThrow();

    const second = await reencryptMfaSecrets(em, currentOnly, { dryRun: false });
    expect(second.counts).toEqual({ reencrypted: 0, alreadyCurrent: 2, unreadable: 0 });
  });

  it('reports a secret whose re-encryption does not read back as unreadable, and keeps it', async () => {
    /** Writes a value whose tag does not match, as a damaged write would. */
    class DamagingCipher extends SecretCipher {
      override encrypt(...args: Parameters<SecretCipher['encrypt']>) {
        const written = super.encrypt(...args);
        const authTag = Buffer.from(written.authTag);
        authTag[0] = authTag[0]! ^ 0x01;
        return { ...written, authTag };
      }
    }
    const damaging = new DamagingCipher(NEW_KEY, [OLD_KEY]);
    for (const dryRun of [true, false]) {
      const rows = [row('e1', 'SECRETUNDEROLDKE', OLD_KEY)];
      const before = rows[0]!.secretAuthTag.toString('hex');
      const { em } = fakeEm(rows);
      const outcome = await reencryptMfaSecrets(em, damaging, { dryRun });
      expect(outcome.counts).toEqual({ reencrypted: 0, alreadyCurrent: 0, unreadable: 1 });
      expect(outcome.unreadable).toEqual([expect.stringContaining('e1')]);
      expect(rows[0]!.secretAuthTag.toString('hex')).toBe(before);
      expect(plaintextOf(rows[0]!, cipher)).toBe('SECRETUNDEROLDKE');
    }
  });

  it('leaves a current secret copied from another row as it is', async () => {
    const source = row('e1', 'COPIEDFROMROWONE', NEW_KEY);
    const copy = { ...source, id: 'e2' };
    const { em } = fakeEm([source, copy]);
    const outcome = await reencryptMfaSecrets(em, currentOnly, { dryRun: false });
    expect(outcome.counts).toEqual({ reencrypted: 0, alreadyCurrent: 2, unreadable: 0 });
    expect(() => plaintextOf(copy, currentOnly)).toThrow();
  });
});
