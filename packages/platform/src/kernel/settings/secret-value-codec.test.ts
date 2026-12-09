import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  SecretKeyMissing,
  SecretKeyInvalid,
  createSecretValueSealer,
  decryptSecretValue,
  encryptSecretValue,
  isSecretEnvelope,
  reencryptSecretValue,
  secretValueIsSet,
  type SecretEnvelope,
  secretValueKeyId,
  settingsSecretKeyRing,
  type SecretValueLocation,
} from './secret-value-codec.js';
import { EncryptionKeyUnknown, type EncryptionKeyRing } from '../crypto/encryption-key-ring.js';

/**
 * T004 — unit tests for the settings secret-value codec (feature 043, FR-021).
 * Written first per Principle III; the codec must satisfy every case below.
 */

const KEY = randomBytes(32).toString('base64');
const OTHER_KEY = randomBytes(32).toString('base64');
const CHANNEL_A = '7d1f2c4e-1b9a-4c3e-9f7a-2d8e6b5a4c31';
const CHANNEL_B = '0b6f4b1e-5c2d-4f8a-9e3b-1a2c3d4e5f60';

const GLOBAL: SecretValueLocation = { tier: 'global', settingCode: 'a.api_key' };
const GLOBAL_OTHER_CODE: SecretValueLocation = { tier: 'global', settingCode: 'b.api_key' };
const ROW_A: SecretValueLocation = {
  tier: 'channel',
  settingCode: 'a.api_key',
  salesChannelId: CHANNEL_A,
};
const ROW_B: SecretValueLocation = {
  tier: 'channel',
  settingCode: 'a.api_key',
  salesChannelId: CHANNEL_B,
};
const DEFAULT: SecretValueLocation = { tier: 'default', settingCode: 'a.api_key' };
const CACHE_A: SecretValueLocation = {
  tier: 'cache',
  settingCode: 'a.api_key',
  salesChannelId: CHANNEL_A,
};
const CACHE_B: SecretValueLocation = {
  tier: 'cache',
  settingCode: 'a.api_key',
  salesChannelId: CHANNEL_B,
};
const CACHE_PLATFORM: SecretValueLocation = {
  tier: 'cache',
  settingCode: 'a.api_key',
  salesChannelId: null,
};

/** An envelope as the writer before 0.115.0 produced it: v1, no additional data. */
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

function failureOf(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('expected the call to throw');
}

describe('secret-value codec (T004)', () => {
  it('round-trips a plaintext through encrypt → decrypt', () => {
    const envelope = encryptSecretValue('sk-ant-test-123', GLOBAL, KEY);
    expect(isSecretEnvelope(envelope)).toBe(true);
    expect(decryptSecretValue(envelope, GLOBAL, KEY)).toBe('sk-ant-test-123');
  });

  it('produces a v2 aes-256-gcm envelope with the key id, base64 fields and no plaintext', () => {
    const envelope = encryptSecretValue('top-secret-value', GLOBAL, KEY);
    expect(envelope).toMatchObject({
      v: 2,
      alg: 'aes-256-gcm',
      kid: settingsSecretKeyRing(KEY).currentKeyId,
    });
    expect(typeof envelope.iv).toBe('string');
    expect(typeof envelope.ct).toBe('string');
    expect(typeof envelope.tag).toBe('string');
    expect(JSON.stringify(envelope)).not.toContain('top-secret-value');
  });

  it('uses a fresh IV per encryption (same plaintext, different ciphertext)', () => {
    const a = encryptSecretValue('same', GLOBAL, KEY);
    const b = encryptSecretValue('same', GLOBAL, KEY);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ct).not.toBe(b.ct);
  });

  it('rejects a tampered ciphertext / auth tag', () => {
    const envelope = encryptSecretValue('payload', GLOBAL, KEY);
    const tampered = { ...envelope, tag: Buffer.from(randomBytes(16)).toString('base64') };
    expect(() => decryptSecretValue(tampered, GLOBAL, KEY)).toThrow();
  });

  it('fails to decrypt with the wrong key', () => {
    const envelope = encryptSecretValue('payload', GLOBAL, KEY);
    expect(() => decryptSecretValue(envelope, GLOBAL, OTHER_KEY)).toThrow();
  });

  it('passes legacy plaintext strings through unchanged on read', () => {
    // Pre-043 secret-ish settings (e.g. search.llm.embedder_api_key) stored
    // plain strings; reads must keep working even without the env key.
    expect(decryptSecretValue('legacy-plaintext-key', GLOBAL, undefined)).toBe(
      'legacy-plaintext-key',
    );
    expect(decryptSecretValue('legacy-plaintext-key', GLOBAL, KEY)).toBe('legacy-plaintext-key');
    expect(decryptSecretValue('', GLOBAL, KEY)).toBe('');
  });

  it('throws SecretKeyMissing when encrypting without a key', () => {
    expect(() => encryptSecretValue('value', GLOBAL, undefined)).toThrow(SecretKeyMissing);
  });

  it('throws SecretKeyMissing when decrypting an envelope without a key', () => {
    const envelope = encryptSecretValue('value', GLOBAL, KEY);
    expect(() => decryptSecretValue(envelope, GLOBAL, undefined)).toThrow(SecretKeyMissing);
  });

  it('rejects keys that do not decode to 32 bytes with a clear SecretKeyInvalid', () => {
    const shortKey = Buffer.from('short').toString('base64');
    expect(() => encryptSecretValue('value', GLOBAL, shortKey)).toThrow(SecretKeyInvalid);
    try {
      encryptSecretValue('value', GLOBAL, shortKey);
    } catch (err) {
      expect((err as Error).message).toMatch(/must decode to 32 bytes/);
      expect((err as SecretKeyInvalid).code).toBe('SETTING_SECRET_KEY_MISSING');
    }
  });

  it('isSecretEnvelope accepts both formats and refuses everything else', () => {
    expect(isSecretEnvelope(encryptSecretValue('x', GLOBAL, KEY))).toBe(true);
    expect(isSecretEnvelope(previousFormat('x', KEY))).toBe(true);
    expect(isSecretEnvelope(previousFormat('x', KEY, false))).toBe(true);
    expect(isSecretEnvelope('plain string')).toBe(false);
    expect(isSecretEnvelope(null)).toBe(false);
    expect(isSecretEnvelope({ v: 2, alg: 'aes-256-gcm', iv: '', ct: '', tag: '' })).toBe(false);
    expect(
      isSecretEnvelope({ v: 2, alg: 'aes-256-gcm', kid: 'NOT-HEX!', iv: '', ct: '', tag: '' }),
    ).toBe(false);
    expect(
      isSecretEnvelope({ v: 3, alg: 'aes-256-gcm', kid: '0123abcd', iv: '', ct: '', tag: '' }),
    ).toBe(false);
    expect(isSecretEnvelope({ v: 1, alg: 'aes-256-gcm' })).toBe(false);
  });

  it('the envelope carries the id of the key it was written under', () => {
    const envelope = encryptSecretValue('payload', GLOBAL, KEY);
    expect(envelope.kid).toMatch(/^[0-9a-f]{8}$/);
    expect(secretValueKeyId(envelope)).toBe(envelope.kid);
    expect(encryptSecretValue('other', GLOBAL, KEY).kid).toBe(envelope.kid);
    expect(encryptSecretValue('payload', GLOBAL, OTHER_KEY).kid).not.toBe(envelope.kid);
  });

  it('the reader accepts a value written under the previous key after rotation', () => {
    const envelope = encryptSecretValue('payload', GLOBAL, KEY);
    expect(decryptSecretValue(envelope, GLOBAL, OTHER_KEY, [KEY])).toBe('payload');
  });

  it('reads an envelope with no key id under the current key or a previous key', () => {
    const legacy = previousFormat('legacy', KEY, false);
    expect(isSecretEnvelope(legacy)).toBe(true);
    expect(secretValueKeyId(legacy)).toBeNull();
    expect(decryptSecretValue(legacy, GLOBAL, KEY)).toBe('legacy');
    expect(decryptSecretValue(legacy, GLOBAL, OTHER_KEY, [KEY])).toBe('legacy');
  });

  it('names the key id when a value was written under a key that is not configured', () => {
    const envelope = encryptSecretValue('payload', GLOBAL, KEY);
    expect(() => decryptSecretValue(envelope, GLOBAL, OTHER_KEY)).toThrow(EncryptionKeyUnknown);
    expect(() => decryptSecretValue(envelope, GLOBAL, OTHER_KEY)).toThrow(envelope.kid);
    expect(() => decryptSecretValue(envelope, GLOBAL, OTHER_KEY)).toThrow(
      'SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS',
    );
  });

  it('secretValueIsSet: envelope or non-empty string ⇒ set; empty/null ⇒ unset', () => {
    expect(secretValueIsSet(encryptSecretValue('x', GLOBAL, KEY))).toBe(true);
    expect(secretValueIsSet(previousFormat('x', KEY))).toBe(true);
    expect(secretValueIsSet('legacy-plaintext')).toBe(true);
    expect(secretValueIsSet('')).toBe(false);
    expect(secretValueIsSet(null)).toBe(false);
    expect(secretValueIsSet(undefined)).toBe(false);
  });
});

describe('secret-value codec — a value opens only where it is stored', () => {
  it('opens at its own location, for every tier', () => {
    for (const location of [GLOBAL, ROW_A, DEFAULT, CACHE_A, CACHE_PLATFORM]) {
      const envelope = encryptSecretValue('payload', location, KEY);
      expect(decryptSecretValue(envelope, location, KEY)).toBe('payload');
    }
  });

  it.each([
    ['the global value of a code, read as a channel row of it', GLOBAL, ROW_A],
    ['a channel row, read as another channel row', ROW_A, ROW_B],
    ['the global value of one code, read as the global value of another', GLOBAL, GLOBAL_OTHER_CODE],
    ['a channel row, read as the cache entry of the same channel', ROW_A, CACHE_A],
    ['a cache entry, read as the cache entry of another channel', CACHE_A, CACHE_B],
    ['a channel cache entry, read as the platform-wide one', CACHE_A, CACHE_PLATFORM],
  ])('refuses %s, the same way as a damaged value', (_label, written, read) => {
    const envelope = encryptSecretValue('payload', written, KEY);
    const flipped = Buffer.from(envelope.tag, 'base64');
    flipped[0] = flipped[0]! ^ 0x01;
    const damaged = { ...envelope, tag: flipped.toString('base64') };
    const moved = failureOf(() => decryptSecretValue(envelope, read, KEY));
    expect(moved).toBe(failureOf(() => decryptSecretValue(damaged, written, KEY)));
  });

  it('a value in the previous format opens at any location', () => {
    for (const withKid of [true, false]) {
      const envelope = previousFormat('payload', KEY, withKid);
      for (const location of [GLOBAL, ROW_A, ROW_B, CACHE_PLATFORM, GLOBAL_OTHER_CODE]) {
        expect(decryptSecretValue(envelope, location, KEY)).toBe('payload');
      }
    }
  });

  it.each([
    ['keeping its key id', true],
    ['dropping its key id', false],
  ])(
    'refuses a current-format value relabelled as the previous format, %s, the same way as a damaged value',
    (_label, keepKid) => {
      const envelope = encryptSecretValue('payload', ROW_A, KEY);
      const { kid, ...rest } = envelope;
      const relabelled = { ...rest, v: 1, ...(keepKid ? { kid } : {}) };
      expect(isSecretEnvelope(relabelled)).toBe(true);
      const flipped = Buffer.from(envelope.tag, 'base64');
      flipped[0] = flipped[0]! ^ 0x01;
      const damaged = { ...envelope, tag: flipped.toString('base64') };
      const relabelledFailure = failureOf(() =>
        decryptSecretValue(relabelled, ROW_A, KEY, [OTHER_KEY]),
      );
      expect(relabelledFailure).toBe(failureOf(() => decryptSecretValue(damaged, ROW_A, KEY)));
    },
  );

  it('refuses a location component that holds a colon', () => {
    expect(() =>
      encryptSecretValue('payload', { tier: 'global', settingCode: 'a:b' }, KEY),
    ).toThrow();
  });

  it('createSecretValueSealer checks the key once and seals for each location', () => {
    expect(() => createSecretValueSealer(undefined)).toThrow(SecretKeyMissing);
    expect(() => createSecretValueSealer(randomBytes(16).toString('base64'))).toThrow(
      SecretKeyInvalid,
    );
    const seal = createSecretValueSealer(KEY);
    const a = seal('payload', ROW_A);
    const b = seal('payload', ROW_B);
    expect(a.v).toBe(2);
    expect(decryptSecretValue(a, ROW_A, KEY)).toBe('payload');
    expect(decryptSecretValue(b, ROW_B, KEY)).toBe('payload');
    expect(() => decryptSecretValue(a, ROW_B, KEY)).toThrow();
  });
});

describe('reencryptSecretValue — moving values to the current format', () => {
  const ring = settingsSecretKeyRing(KEY, [OTHER_KEY]);

  it('re-encrypts a previous-format value under the current key into the new format', () => {
    const result = reencryptSecretValue(previousFormat('payload', KEY), ROW_A, ring);
    expect(result.verdict).toBe('reencrypted');
    if (result.verdict !== 'reencrypted') return;
    expect(result.value).toMatchObject({ v: 2, kid: ring.currentKeyId });
    expect(decryptSecretValue(result.value, ROW_A, KEY)).toBe('payload');
    expect(() => decryptSecretValue(result.value, ROW_B, KEY)).toThrow();
  });

  it('re-encrypts a previous-format value with no key id', () => {
    const result = reencryptSecretValue(previousFormat('payload', OTHER_KEY, false), GLOBAL, ring);
    expect(result.verdict).toBe('reencrypted');
  });

  it('leaves a current-format value under the current key alone', () => {
    const current = encryptSecretValue('payload', ROW_A, KEY);
    expect(reencryptSecretValue(current, ROW_A, ring)).toEqual({ verdict: 'already-current' });
  });

  it('re-encrypts a current-format value under a previous key at its location', () => {
    const old = encryptSecretValue('payload', ROW_A, OTHER_KEY);
    const result = reencryptSecretValue(old, ROW_A, ring);
    expect(result.verdict).toBe('reencrypted');
    if (result.verdict !== 'reencrypted') return;
    expect(decryptSecretValue(result.value, ROW_A, KEY)).toBe('payload');
  });

  it('reports a previous-key value read at the wrong location as unreadable', () => {
    const old = encryptSecretValue('payload', ROW_A, OTHER_KEY);
    expect(reencryptSecretValue(old, ROW_B, ring).verdict).toBe('unreadable');
  });

  it('reports a value whose re-encryption does not read back as unreadable', () => {
    /** A ring writing values whose tag does not match, as a damaged write would. */
    const damaging = Object.assign(Object.create(ring) as EncryptionKeyRing, {
      encrypt(plaintext: string, aad?: Buffer) {
        const written = ring.encrypt(plaintext, aad);
        const tag = Buffer.from(written.tag);
        tag[0] = tag[0]! ^ 0x01;
        return { ...written, tag };
      },
    });
    for (const stored of [
      'plain',
      previousFormat('payload', KEY),
      encryptSecretValue('payload', ROW_A, OTHER_KEY),
    ]) {
      const result = reencryptSecretValue(stored, ROW_A, damaging);
      expect(result.verdict).toBe('unreadable');
      if (result.verdict !== 'unreadable') return;
      expect(result.reason).toContain(ring.currentKeyId);
    }
  });

  it('encrypts a stored plaintext bound to its location', () => {
    const result = reencryptSecretValue('plain', GLOBAL, ring);
    expect(result.verdict).toBe('reencrypted');
    if (result.verdict !== 'reencrypted') return;
    expect(result.value.v).toBe(2);
    expect(decryptSecretValue(result.value, GLOBAL, KEY)).toBe('plain');
    expect(reencryptSecretValue('', GLOBAL, ring)).toEqual({ verdict: 'skipped' });
  });
});

describe('secret-value codec — the GCM tag is the full 16 bytes', () => {
  /** An envelope as written before the tag length was stated: the cipher's default, 16 bytes. */
  function writtenWithDefaultTag(plaintext: string, keyBase64: string): SecretEnvelope {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyBase64, 'base64'), iv);
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return { v: 1, alg: 'aes-256-gcm', iv: iv.toString('base64'), ct: ct.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
  }

  it('writes a 16-byte tag', () => {
    expect(Buffer.from(encryptSecretValue('x', GLOBAL, KEY).tag, 'base64')).toHaveLength(16);
  });

  it('reads a value stored before the tag length was stated', () => {
    expect(decryptSecretValue(writtenWithDefaultTag('sk-stored-earlier', KEY), GLOBAL, KEY)).toBe('sk-stored-earlier');
  });

  it('refuses a shortened tag, even one cut from the genuine tag', () => {
    const envelope = encryptSecretValue('sk-ant-test-123', GLOBAL, KEY);
    for (const length of [4, 8, 12, 15]) {
      const tag = Buffer.from(envelope.tag, 'base64').subarray(0, length).toString('base64');
      expect(() => decryptSecretValue({ ...envelope, tag }, GLOBAL, KEY)).toThrow();
    }
  });
});
