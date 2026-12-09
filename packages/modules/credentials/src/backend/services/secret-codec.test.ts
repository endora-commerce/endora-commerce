import { createCipheriv, randomBytes } from 'crypto';
import { describe, expect, it } from 'vitest';
import {
  SecretKeyInvalid,
  SecretKeyMissing,
  credentialsSecretKeyRing,
  decryptSecretValue,
  encryptSecretValue,
  isSecretEnvelope,
  reencryptSecretValue,
  secretValueIsSet,
  type SecretEnvelope,
  secretValueKeyId,
} from './secret-value-codec.js';
import { EncryptionKeyRing, EncryptionKeyUnknown } from '@endora-commerce/platform/kernel';

/**
 * The AES-256-GCM codec for secret credential fields: round-trip,
 * set-detection, fail-closed on a missing/invalid key, and the binding of a
 * value to the configuration and field it is stored in.
 */
const HERE = { configurationId: '0b6f8f6e-6a43-4b8e-9d0f-6f1b0c1d2e3f', field: 'apiKey' } as const;
const OTHER_ROW = { configurationId: '5c1e2d3f-7b8a-4c9d-8e0f-1a2b3c4d5e6f', field: 'apiKey' } as const;
const OTHER_FIELD = { configurationId: HERE.configurationId, field: 'password' } as const;

/** An envelope as the writer before 0.115.0 produced it: `v: 1`, bound to no location. */
function previousFormat(plaintext: string, key: string, withKid = true): SecretEnvelope {
  const sealed = EncryptionKeyRing.create({
    variable: 'SETTINGS_SECRET_ENCRYPTION_KEY',
    current: key,
  }).encrypt(plaintext);
  return {
    v: 1,
    alg: 'aes-256-gcm',
    ...(withKid ? { kid: sealed.keyId } : {}),
    iv: sealed.iv.toString('base64'),
    ct: sealed.ct.toString('base64'),
    tag: sealed.tag.toString('base64'),
  };
}

describe('credentials secret-value-codec [unit]', () => {
  const key = randomBytes(32).toString('base64');

  it('round-trips a secret through encrypt/decrypt', () => {
    const envelope = encryptSecretValue('sk-super-secret', HERE, key);
    expect(isSecretEnvelope(envelope)).toBe(true);
    expect(JSON.stringify(envelope)).not.toContain('sk-super-secret');
    expect(decryptSecretValue(envelope, HERE, key)).toBe('sk-super-secret');
  });

  it('writes the bound format: v 2 with the key id', () => {
    const envelope = encryptSecretValue('sk-live', HERE, key);
    expect(envelope).toMatchObject({ v: 2, alg: 'aes-256-gcm' });
    expect(envelope.kid).toMatch(/^[0-9a-f]{8}$/);
  });

  it('reports whether a stored value is set', () => {
    expect(secretValueIsSet(encryptSecretValue('x', HERE, key))).toBe(true);
    expect(secretValueIsSet(previousFormat('x', key))).toBe(true);
    expect(secretValueIsSet('legacy-plain')).toBe(true);
    expect(secretValueIsSet('')).toBe(false);
    expect(secretValueIsSet(undefined)).toBe(false);
    expect(secretValueIsSet(null)).toBe(false);
  });

  it('throws SecretKeyMissing when encrypting without a key (fail-closed)', () => {
    expect(() => encryptSecretValue('x', HERE, undefined)).toThrow(SecretKeyMissing);
  });

  it('throws SecretKeyInvalid for a wrong-length key', () => {
    expect(() => encryptSecretValue('x', HERE, randomBytes(16).toString('base64'))).toThrow(
      SecretKeyInvalid,
    );
  });

  it('passes legacy plaintext through decrypt unchanged', () => {
    expect(decryptSecretValue('legacy-plain', HERE, key)).toBe('legacy-plain');
  });

  it('the envelope carries the id of the key it was written under', () => {
    const envelope = encryptSecretValue('sk-live', HERE, key);
    expect(secretValueKeyId(envelope)).toBe(envelope.kid);
  });

  it('the reader accepts a value written under the previous key after rotation', () => {
    const next = randomBytes(32).toString('base64');
    const envelope = encryptSecretValue('sk-live', HERE, key);
    expect(decryptSecretValue(envelope, HERE, next, [key])).toBe('sk-live');
  });

  it('names the key id when a value was written under a key that is not configured', () => {
    const next = randomBytes(32).toString('base64');
    const envelope = encryptSecretValue('sk-live', HERE, key);
    expect(() => decryptSecretValue(envelope, HERE, next)).toThrow(EncryptionKeyUnknown);
    expect(() => decryptSecretValue(envelope, HERE, next)).toThrow(envelope.kid);
  });
});

describe('credentials secret-value-codec — a value opens only where it is stored [unit]', () => {
  const key = randomBytes(32).toString('base64');

  it('refuses a value copied into another configuration', () => {
    const envelope = encryptSecretValue('sk-live', HERE, key);
    expect(() => decryptSecretValue(envelope, OTHER_ROW, key)).toThrow();
  });

  it('refuses a value copied into another field of the same configuration', () => {
    const envelope = encryptSecretValue('sk-live', HERE, key);
    expect(() => decryptSecretValue(envelope, OTHER_FIELD, key)).toThrow();
  });

  it('refuses a bound value relabelled as the previous format', () => {
    const envelope = encryptSecretValue('sk-live', HERE, key);
    expect(() => decryptSecretValue({ ...envelope, v: 1 }, HERE, key)).toThrow();
  });

  it('refuses a location component that is empty or holds a colon in the id', () => {
    expect(() => encryptSecretValue('x', { configurationId: '', field: 'apiKey' }, key)).toThrow();
    expect(() => encryptSecretValue('x', { configurationId: 'a:b', field: 'apiKey' }, key)).toThrow();
    expect(() => encryptSecretValue('x', { configurationId: 'a', field: '' }, key)).toThrow();
  });

  it('still reads a value in the previous format, wherever it is stored', () => {
    const old = previousFormat('sk-old', key);
    expect(decryptSecretValue(old, HERE, key)).toBe('sk-old');
    expect(decryptSecretValue(old, OTHER_ROW, key)).toBe('sk-old');
  });

  it('still reads a previous-format value with no key id, under the current or a previous key', () => {
    const next = randomBytes(32).toString('base64');
    const legacy = previousFormat('sk-legacy', key, false);
    expect(decryptSecretValue(legacy, HERE, key)).toBe('sk-legacy');
    expect(decryptSecretValue(legacy, HERE, next, [key])).toBe('sk-legacy');
  });
});

describe('credentials secret-value-codec — re-encryption [unit]', () => {
  const key = randomBytes(32).toString('base64');
  const previous = randomBytes(32).toString('base64');
  const ring = credentialsSecretKeyRing(key, [previous]);

  it('moves a previous-format value under the current key to the bound format', () => {
    const result = reencryptSecretValue(previousFormat('sk-old', key), HERE, ring);
    expect(result.verdict).toBe('reencrypted');
    if (result.verdict !== 'reencrypted') return;
    expect(result.value).toMatchObject({ v: 2, kid: ring.currentKeyId });
    expect(decryptSecretValue(result.value, HERE, key)).toBe('sk-old');
    expect(() => decryptSecretValue(result.value, OTHER_ROW, key)).toThrow();
  });

  it('moves a bound value under a previous key to the current key', () => {
    const result = reencryptSecretValue(encryptSecretValue('sk', HERE, previous), HERE, ring);
    expect(result.verdict).toBe('reencrypted');
    if (result.verdict !== 'reencrypted') return;
    expect(result.value.kid).toBe(ring.currentKeyId);
  });

  it('leaves a bound value under the current key alone', () => {
    expect(reencryptSecretValue(encryptSecretValue('sk', HERE, key), HERE, ring).verdict).toBe(
      'already-current',
    );
  });

  it('skips anything that is not an envelope', () => {
    for (const stored of ['plain', '', null, undefined, 42, { v: 3 }]) {
      expect(reencryptSecretValue(stored, HERE, ring).verdict).toBe('skipped');
    }
  });

  it('reports a bound value moved from another location as unreadable', () => {
    const moved = encryptSecretValue('sk', OTHER_ROW, previous);
    const result = reencryptSecretValue(moved, HERE, ring);
    expect(result.verdict).toBe('unreadable');
  });

  it('reports a previous-format value under a field key it cannot be bound to as unreadable', () => {
    const result = reencryptSecretValue(previousFormat('sk', key), { ...HERE, field: '' }, ring);
    expect(result.verdict).toBe('unreadable');
    if (result.verdict !== 'unreadable') return;
    expect(result.reason).toBe(
      'its location cannot be bound: A credential field key must be non-empty.',
    );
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
    for (const stored of [previousFormat('sk', key), encryptSecretValue('sk', HERE, previous)]) {
      const result = reencryptSecretValue(stored, HERE, damaging);
      expect(result.verdict).toBe('unreadable');
      if (result.verdict !== 'unreadable') return;
      expect(result.reason).toBe(
        `its re-encryption under the key with id "${ring.currentKeyId}" does not read back`,
      );
    }
  });
});

describe('credentials secret-value-codec — the GCM tag is the full 16 bytes [unit]', () => {
  const key = randomBytes(32).toString('base64');

  /** An envelope as written before the tag length was stated: the cipher's default, 16 bytes. */
  function writtenWithDefaultTag(plaintext: string): SecretEnvelope {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return { v: 1, alg: 'aes-256-gcm', iv: iv.toString('base64'), ct: ct.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
  }

  it('reads a value stored before the tag length was stated', () => {
    expect(decryptSecretValue(writtenWithDefaultTag('client-secret'), HERE, key)).toBe('client-secret');
  });

  it('refuses a shortened tag, even one cut from the genuine tag', () => {
    const envelope = encryptSecretValue('client-secret', HERE, key);
    for (const length of [4, 8, 12, 15]) {
      const tag = Buffer.from(envelope.tag, 'base64').subarray(0, length).toString('base64');
      expect(() => decryptSecretValue({ ...envelope, tag }, HERE, key)).toThrow();
    }
  });
});
