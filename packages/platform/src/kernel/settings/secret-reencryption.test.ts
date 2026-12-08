import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { reencryptSecretSettings } from './secret-reencryption.js';
import {
  decryptSecretValue,
  encryptSecretValue,
  secretValueKeyId,
  settingsSecretKeyRing,
  type SecretValueLocation,
} from './secret-value-codec.js';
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
const CH1 = '7d1f2c4e-1b9a-4c3e-9f7a-2d8e6b5a4c31';
const CH2 = '0b6f4b1e-5c2d-4f8a-9e3b-1a2c3d4e5f60';

const global = (settingCode: string): SecretValueLocation => ({ tier: 'global', settingCode });
const row = (settingCode: string, salesChannelId: string): SecretValueLocation => ({
  tier: 'channel',
  settingCode,
  salesChannelId,
});

/** An envelope as the writer before 0.115.0 produced it: v1, bound to no location. */
function previousFormat(plaintext: string, key: string, withKid = true): Record<string, unknown> {
  const sealed = settingsSecretKeyRing(key).encrypt(plaintext);
  return {
    v: 1,
    alg: 'aes-256-gcm',
    ...(withKid ? { kid: sealed.keyId } : {}),
    iv: sealed.iv.toString('base64'),
    ct: sealed.ct.toString('base64'),
    tag: sealed.tag.toString('base64'),
  };
}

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
    salesChannel: { id: v['channel'] },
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
  return {
    settings: [
      {
        id: 's1',
        code: 'a.api_key',
        valueType: 'secret',
        globalValue: encryptSecretValue('global-old', global('a.api_key'), OLD_KEY),
      },
      {
        id: 's2',
        code: 'b.api_key',
        valueType: 'secret',
        globalValue: encryptSecretValue('global-new', global('b.api_key'), NEW_KEY),
      },
      { id: 's3', code: 'c.api_key', valueType: 'secret', globalValue: null },
      { id: 's4', code: 'd.title', valueType: 'string', globalValue: 'not a secret' },
    ],
    values: [
      {
        id: 'v1',
        settingCode: 'a.api_key',
        channel: CH1,
        value: encryptSecretValue('channel-old', row('a.api_key', CH1), OLD_KEY),
      },
      {
        id: 'v2',
        settingCode: 'c.api_key',
        channel: CH1,
        value: previousFormat('legacy-envelope', OLD_KEY, false),
      },
      {
        id: 'v3',
        settingCode: 'c.api_key',
        channel: CH2,
        value: encryptSecretValue('stray', row('c.api_key', CH2), STRAY_KEY),
      },
      {
        id: 'v4',
        settingCode: 'b.api_key',
        channel: CH1,
        value: encryptSecretValue('channel-new', row('b.api_key', CH1), NEW_KEY),
      },
      { id: 'v5', settingCode: 'a.api_key', channel: CH2, value: '' },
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
    const newKid = settingsSecretKeyRing(NEW_KEY).currentKeyId;
    expect(secretValueKeyId(db.settings[0]!['globalValue'])).toBe(newKid);
    expect(decryptSecretValue(db.settings[0]!['globalValue'], global('a.api_key'), NEW_KEY)).toBe(
      'global-old',
    );
    expect(decryptSecretValue(db.values[0]!['value'], row('a.api_key', CH1), NEW_KEY)).toBe(
      'channel-old',
    );
    expect(decryptSecretValue(db.values[1]!['value'], row('c.api_key', CH1), NEW_KEY)).toBe(
      'legacy-envelope',
    );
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
    expect(
      decryptSecretValue(db.settings[0]!['globalValue'], global('a.api_key'), NEW_KEY, []),
    ).toBe('global-old');
    expect(
      decryptSecretValue(db.values[0]!['value'], row('a.api_key', CH1), NEW_KEY, []),
    ).toBe('channel-old');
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
    expect(
      decryptSecretValue(db.settings[0]!['globalValue'], global('a.api_key'), NEW_KEY, []),
    ).toBe('plain');
  });

  it('moves values in the previous format under the current key to the new format, once', async () => {
    const db = fakeDb({
      settings: [
        {
          id: 's1',
          code: 'a.api_key',
          valueType: 'secret',
          globalValue: previousFormat('global-v1', NEW_KEY),
        },
      ],
      values: [
        { id: 'v1', settingCode: 'a.api_key', channel: CH1, value: previousFormat('one', NEW_KEY) },
        { id: 'v2', settingCode: 'a.api_key', channel: CH2, value: previousFormat('two', NEW_KEY) },
      ],
    });
    const cache = fakeInvalidation();

    const dry = await reencryptSecretSettings(db.em, { ...OPTIONS, dryRun: true });
    expect(dry.counts).toEqual({ reencrypted: 3, alreadyCurrent: 0, unreadable: 0 });
    expect(db.settings[0]!['globalValue']).toMatchObject({ v: 1 });

    const first = await reencryptSecretSettings(db.em, { ...OPTIONS, cache });
    expect(first.counts).toEqual({ reencrypted: 3, alreadyCurrent: 0, unreadable: 0 });
    expect(db.settings[0]!['globalValue']).toMatchObject({ v: 2 });
    expect(db.values.map((v) => (v['value'] as { v: number }).v)).toEqual([2, 2]);
    expect(cache.dropped).toEqual(['a.api_key']);
    expect(decryptSecretValue(db.values[0]!['value'], row('a.api_key', CH1), NEW_KEY)).toBe('one');
    expect(() =>
      decryptSecretValue(db.values[0]!['value'], row('a.api_key', CH2), NEW_KEY),
    ).toThrow();
    expect(
      decryptSecretValue(db.settings[0]!['globalValue'], global('a.api_key'), NEW_KEY),
    ).toBe('global-v1');

    const second = await reencryptSecretSettings(db.em, OPTIONS);
    expect(second.counts).toEqual({ reencrypted: 0, alreadyCurrent: 3, unreadable: 0 });
  });
});
