import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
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

function seed(): Row[] {
  return [
    { id: 'f1', name: 'google', tokenSecret: encryptFeedToken('tok-old', OLD_KEY) },
    { id: 'f2', name: 'ceneo', tokenSecret: encryptFeedToken('tok-new', NEW_KEY) },
    { id: 'f3', name: 'skapiec', tokenSecret: encryptFeedToken('tok-stray', STRAY_KEY) },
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
    expect(decryptFeedToken(rows[0]!.tokenSecret, NEW_KEY, [])).toBe('tok-old');
    expect(feedTokenKeyId(rows[0]!.tokenSecret)).toBe(encryptFeedToken('x', NEW_KEY)!.kid);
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
});
