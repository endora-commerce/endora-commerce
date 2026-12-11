import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { EncryptionKeyRing } from '@endora-commerce/platform/kernel';
import { decryptFeedToken, encryptFeedToken, feedTokenKeyId } from './token-secret-codec.js';
import { reencryptFeedTokens } from './token-reencryption.js';

/**
 * Re-encrypting every stored feed token under the current key, against an
 * in-memory stand-in for the `EntityManager` calls it makes.
 */

const OLD_KEY = randomBytes(32).toString('base64');
const NEW_KEY = randomBytes(32).toString('base64');
const STRAY_KEY = randomBytes(32).toString('base64');

interface Row {
  id: string;
  name: string;
  tokenSecret: unknown;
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

const on = (feedId: string) => ({ feedId });

/** An envelope as the writer before 0.115.0 produced it: `v: 1`, bound to no feed. */
function previousFormat(token: string, key: string) {
  const sealed = EncryptionKeyRing.create({
    variable: 'SETTINGS_SECRET_ENCRYPTION_KEY',
    current: key,
  }).encrypt(token);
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
    { id: 'f1', name: 'google', tokenSecret: encryptFeedToken('tok-old', on('f1'), OLD_KEY) },
    { id: 'f2', name: 'ceneo', tokenSecret: encryptFeedToken('tok-new', on('f2'), NEW_KEY) },
    { id: 'f3', name: 'skapiec', tokenSecret: encryptFeedToken('tok-stray', on('f3'), STRAY_KEY) },
    { id: 'f4', name: 'legacy', tokenSecret: null },
  ];
}

const OPTIONS = { tokenEncryptionKey: NEW_KEY, previousTokenEncryptionKeys: [OLD_KEY] };

describe('reencryptFeedTokens', () => {
  it('re-encrypts every stored token under the current key and reports the counts', async () => {
    const rows = seed();
    const { em } = fakeEm(rows);
    const outcome = await reencryptFeedTokens(em, { ...OPTIONS, dryRun: false, batchSize: 2 });
    expect(outcome.counts).toEqual({ reencrypted: 1, alreadyCurrent: 1, unreadable: 1 });
    expect(outcome.unreadable).toEqual([expect.stringContaining('skapiec')]);
    expect(decryptFeedToken(rows[0]!.tokenSecret, on('f1'), NEW_KEY, [])).toBe('tok-old');
    expect(feedTokenKeyId(rows[0]!.tokenSecret)).toBe(encryptFeedToken('x', on('f1'), NEW_KEY)!.kid);
    expect(rows[3]!.tokenSecret).toBeNull();
  });

  it('is idempotent: a second run finds every readable token current', async () => {
    const rows = seed();
    const { em } = fakeEm(rows);
    await reencryptFeedTokens(em, { ...OPTIONS, dryRun: false, batchSize: 2 });
    const second = await reencryptFeedTokens(em, { ...OPTIONS, dryRun: false, batchSize: 2 });
    expect(second.counts).toEqual({ reencrypted: 0, alreadyCurrent: 2, unreadable: 1 });
  });

  it('a dry run reports the same counts and writes nothing', async () => {
    const rows = seed();
    const before = JSON.stringify(rows);
    const { em, flushes } = fakeEm(rows);
    const outcome = await reencryptFeedTokens(em, { ...OPTIONS, dryRun: true, batchSize: 2 });
    expect(outcome.counts).toEqual({ reencrypted: 1, alreadyCurrent: 1, unreadable: 1 });
    expect(JSON.stringify(rows)).toBe(before);
    expect(flushes()).toBe(0);
  });

  it('moves previous-format tokens to the bound format, and a second run moves none', async () => {
    const rows: Row[] = [
      { id: 'f1', name: 'google', tokenSecret: previousFormat('tok-current', NEW_KEY) },
      { id: 'f2', name: 'ceneo', tokenSecret: previousFormat('tok-old', OLD_KEY) },
    ];
    const { em } = fakeEm(rows);
    const first = await reencryptFeedTokens(em, { ...OPTIONS, dryRun: false, batchSize: 1 });
    expect(first.counts).toEqual({ reencrypted: 2, alreadyCurrent: 0, unreadable: 0 });
    expect(rows[0]!.tokenSecret).toMatchObject({ v: 2 });
    expect(decryptFeedToken(rows[0]!.tokenSecret, on('f1'), NEW_KEY)).toBe('tok-current');
    expect(decryptFeedToken(rows[1]!.tokenSecret, on('f2'), NEW_KEY)).toBe('tok-old');
    expect(decryptFeedToken(rows[0]!.tokenSecret, on('f2'), NEW_KEY)).toBeNull();

    const second = await reencryptFeedTokens(em, { ...OPTIONS, dryRun: false, batchSize: 1 });
    expect(second.counts).toEqual({ reencrypted: 0, alreadyCurrent: 2, unreadable: 0 });
  });

  it('reports a token moved from another feed as unreadable and leaves it as stored', async () => {
    const moved = encryptFeedToken('tok', on('f9'), OLD_KEY);
    const rows: Row[] = [{ id: 'f1', name: 'google', tokenSecret: moved }];
    const { em } = fakeEm(rows);
    const outcome = await reencryptFeedTokens(em, { ...OPTIONS, dryRun: false, batchSize: 1 });
    expect(outcome.counts).toEqual({ reencrypted: 0, alreadyCurrent: 0, unreadable: 1 });
    expect(outcome.unreadable).toEqual([expect.stringContaining('feed "google" (f1)')]);
    expect(rows[0]!.tokenSecret).toBe(moved);
  });
});
