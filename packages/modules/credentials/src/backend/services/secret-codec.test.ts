import { createCipheriv, randomBytes } from 'crypto';
import { describe, expect, it } from 'vitest';
import {
  SecretKeyInvalid,
  SecretKeyMissing,
  decryptSecretValue,
  encryptSecretValue,
  isSecretEnvelope,
  secretValueIsSet,
  type SecretEnvelope,
  secretValueKeyId,
} from './secret-value-codec.js';
import { EncryptionKeyUnknown } from '@endora-commerce/platform/kernel';

/**
 * Feature 058 US1 (T018) — the duplicated AES-256-GCM secret codec.
 * Round-trip, set-detection, and fail-closed on a missing/invalid key.
 */
describe('credentials secret-value-codec [unit]', () => {
  const key = randomBytes(32).toString('base64');

  it('round-trips a secret through encrypt/decrypt', () => {
    const envelope = encryptSecretValue('sk-super-secret', key);
    expect(isSecretEnvelope(envelope)).toBe(true);
    expect(JSON.stringify(envelope)).not.toContain('sk-super-secret');
    expect(decryptSecretValue(envelope, key)).toBe('sk-super-secret');
  });

  it('reports whether a stored value is set', () => {
    expect(secretValueIsSet(encryptSecretValue('x', key))).toBe(true);
    expect(secretValueIsSet('legacy-plain')).toBe(true);
    expect(secretValueIsSet('')).toBe(false);
    expect(secretValueIsSet(undefined)).toBe(false);
    expect(secretValueIsSet(null)).toBe(false);
  });

  it('throws SecretKeyMissing when encrypting without a key (fail-closed)', () => {
    expect(() => encryptSecretValue('x', undefined)).toThrow(SecretKeyMissing);
  });

  it('throws SecretKeyInvalid for a wrong-length key', () => {
    expect(() => encryptSecretValue('x', randomBytes(16).toString('base64'))).toThrow(SecretKeyInvalid);
  });

  it('passes legacy plaintext through decrypt unchanged', () => {
    expect(decryptSecretValue('legacy-plain', key)).toBe('legacy-plain');
  });

  it('the envelope carries the id of the key it was written under', () => {
    const envelope = encryptSecretValue('sk-live', key);
    expect(envelope.kid).toMatch(/^[0-9a-f]{8}$/);
    expect(secretValueKeyId(envelope)).toBe(envelope.kid);
  });

  it('the reader accepts a value written under the previous key after rotation', () => {
    const next = randomBytes(32).toString('base64');
    const envelope = encryptSecretValue('sk-live', key);
    expect(decryptSecretValue(envelope, next, [key])).toBe('sk-live');
  });

  it('reads an envelope with no key id under the current key or a previous key', () => {
    const next = randomBytes(32).toString('base64');
    const { kid: _dropped, ...legacy } = encryptSecretValue('sk-legacy', key);
    expect(decryptSecretValue(legacy, key)).toBe('sk-legacy');
    expect(decryptSecretValue(legacy, next, [key])).toBe('sk-legacy');
  });

  it('names the key id when a value was written under a key that is not configured', () => {
    const next = randomBytes(32).toString('base64');
    const envelope = encryptSecretValue('sk-live', key);
    expect(() => decryptSecretValue(envelope, next)).toThrow(EncryptionKeyUnknown);
    expect(() => decryptSecretValue(envelope, next)).toThrow(envelope.kid!);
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
    expect(decryptSecretValue(writtenWithDefaultTag('client-secret'), key)).toBe('client-secret');
  });

  it('refuses a shortened tag, even one cut from the genuine tag', () => {
    const envelope = encryptSecretValue('client-secret', key);
    for (const length of [4, 8, 12, 15]) {
      const tag = Buffer.from(envelope.tag, 'base64').subarray(0, length).toString('base64');
      expect(() => decryptSecretValue({ ...envelope, tag }, key)).toThrow();
    }
  });
});
