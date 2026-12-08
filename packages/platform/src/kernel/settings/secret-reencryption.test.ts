import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { reencryptSecretSettings } from './secret-reencryption.js';
import { decryptSecretValue, encryptSecretValue, secretValueKeyId } from './secret-value-codec.js';
import { Setting } from './setting.entity.js';
import { SettingValue } from './setting-value.entity.js';
import type { SettingsCacheInvalidation } from './settings-cache.js';

/**
 * Re-encrypting every stored `secret` setting value under the current key,
 * against an in-memory stand-in for the few `EntityManager` calls it makes.
 */

const OLD_KEY = randomBytes(32).toString('base64');
const NEW_KEY = randomBytes(32).toString('base64');
const STRAY_KEY = randomBytes(32).toString('base64');

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([field, expected]) => {
    const actual = row[field];
    const id = actual && typeof actual === 'object' ? (actual as Row)['id'] : actual;
    if (expected && typeof expected === 'object' && '$in' in expected) {
      return (expected as { $in: unknown[] }).$in.includes(id);
    }
    if (expected && typeof expected === 'object' && '$gt' in expected) {
      return String(id) > String((expected as { $gt: unknown }).$gt);
    }
    return actual === expected;
  });
}

function fakeDb(seed: { settings: Row[]; values: Row[] }) {
  const settings = seed.settings;
  const values: Row[] = seed.values.map((v) => ({
    ...v,
    setting: settings.find((s) => s['code'] === v['settingCode']),
  }));
  let flushes = 0;
  const em = {
    find: async (entity: unknown, where: Row = {}, options: { limit?: number } = {}) => {
      const table = entity === Setting ? settings : entity === SettingValue ? values : null;
      if (!table) throw new Error('fake em: unexpected entity');
      const found = table
        .filter((row) => matches(row, where))
        .sort((a, b) => String(a['id']).localeCompare(String(b['id'])));
      return options.limit === undefined ? found : found.slice(0, options.limit);
    },
    flush: async () => {
      flushes += 1;
    },
    clear: () => undefined,
  };
  return { em: em as unknown as EntityManager, settings, values, flushes: () => flushes };
}

function fakeInvalidation(): SettingsCacheInvalidation & { dropped: string[] } {
  const dropped: string[] = [];
  return {
    dropped,
    invalidateAfterWrite: async (code: string) => {
      dropped.push(code);
      return 1;
    },
    invalidateAllAfterWrite: async () => 0,
  };
}

function seed() {
  const { kid: _dropped, ...legacy } = encryptSecretValue('legacy-envelope', OLD_KEY);
  return {
    settings: [
      { id: 's1', code: 'a.api_key', valueType: 'secret', globalValue: encryptSecretValue('global-old', OLD_KEY) },
      { id: 's2', code: 'b.api_key', valueType: 'secret', globalValue: encryptSecretValue('global-new', NEW_KEY) },
      { id: 's3', code: 'c.api_key', valueType: 'secret', globalValue: null },
      { id: 's4', code: 'd.title', valueType: 'string', globalValue: 'not a secret' },
    ],
    values: [
      { id: 'v1', settingCode: 'a.api_key', value: encryptSecretValue('channel-old', OLD_KEY) },
      { id: 'v2', settingCode: 'c.api_key', value: legacy },
      { id: 'v3', settingCode: 'c.api_key', value: encryptSecretValue('stray', STRAY_KEY) },
      { id: 'v4', settingCode: 'b.api_key', value: encryptSecretValue('channel-new', NEW_KEY) },
      { id: 'v5', settingCode: 'a.api_key', value: '' },
    ],
  };
}

const OPTIONS = { secretEncryptionKey: NEW_KEY, previousSecretEncryptionKeys: [OLD_KEY] };

describe('reencryptSecretSettings', () => {
  it('re-encrypts every stored secret value under the current key and reports the counts', async () => {
    const db = fakeDb(seed());
    const cache = fakeInvalidation();
    const outcome = await reencryptSecretSettings(db.em, { ...OPTIONS, batchSize: 2, cache });

    expect(outcome.counts).toEqual({ reencrypted: 3, alreadyCurrent: 2, unreadable: 1 });
    const newKid = secretValueKeyId(encryptSecretValue('x', NEW_KEY));
    expect(secretValueKeyId(db.settings[0]!['globalValue'])).toBe(newKid);
    expect(decryptSecretValue(db.settings[0]!['globalValue'], NEW_KEY)).toBe('global-old');
    expect(decryptSecretValue(db.values[0]!['value'], NEW_KEY)).toBe('channel-old');
    expect(decryptSecretValue(db.values[1]!['value'], NEW_KEY)).toBe('legacy-envelope');
    expect(secretValueKeyId(db.values[2]!['value'])).not.toBe(newKid);
    expect(db.values[4]!['value']).toBe('');
    expect(db.settings[3]!['globalValue']).toBe('not a secret');
    expect([...cache.dropped].sort()).toEqual(['a.api_key', 'c.api_key']);
    expect(db.flushes()).toBeGreaterThan(0);
  });

  it('names the setting of every value it could not read', async () => {
    const db = fakeDb(seed());
    const outcome = await reencryptSecretSettings(db.em, OPTIONS);
    expect(outcome.unreadable).toEqual([expect.stringContaining('c.api_key')]);
  });

  it('is idempotent: a second run finds every readable value current', async () => {
    const db = fakeDb(seed());
    await reencryptSecretSettings(db.em, OPTIONS);
    const second = await reencryptSecretSettings(db.em, OPTIONS);
    expect(second.counts).toEqual({ reencrypted: 0, alreadyCurrent: 5, unreadable: 1 });
  });

  it('after re-encryption the values read without the previous key', async () => {
    const db = fakeDb(seed());
    await reencryptSecretSettings(db.em, OPTIONS);
    expect(decryptSecretValue(db.settings[0]!['globalValue'], NEW_KEY, [])).toBe('global-old');
    expect(decryptSecretValue(db.values[0]!['value'], NEW_KEY, [])).toBe('channel-old');
  });

  it('a dry run reports the same counts and writes nothing', async () => {
    const db = fakeDb(seed());
    const before = JSON.stringify([db.settings, db.values.map((v) => v['value'])]);
    const cache = fakeInvalidation();
    const outcome = await reencryptSecretSettings(db.em, { ...OPTIONS, dryRun: true, cache });
    expect(outcome.counts).toEqual({ reencrypted: 3, alreadyCurrent: 2, unreadable: 1 });
    expect(JSON.stringify([db.settings, db.values.map((v) => v['value'])])).toBe(before);
    expect(db.flushes()).toBe(0);
    expect(cache.dropped).toEqual([]);
  });

  it('encrypts a stored plaintext secret under the current key', async () => {
    const db = fakeDb({
      settings: [{ id: 's1', code: 'a.api_key', valueType: 'secret', globalValue: 'plain' }],
      values: [],
    });
    const outcome = await reencryptSecretSettings(db.em, OPTIONS);
    expect(outcome.counts.reencrypted).toBe(1);
    expect(decryptSecretValue(db.settings[0]!['globalValue'], NEW_KEY, [])).toBe('plain');
  });
});
