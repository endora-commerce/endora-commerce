import { describe, expect, it } from 'vitest';
import { createCipheriv, randomBytes } from 'crypto';
import { EncryptionKeyUnknown } from '@endora-commerce/platform/kernel';
import {
  SecretCipher,
  mfaKeysFromEnvironment,
  safeEqual,
} from './secret-cipher.js';

const KEY = randomBytes(32).toString('base64');
const OLD_KEY = randomBytes(32).toString('base64');

/** A row as the writer before key ids stored it: bare GCM output. */
function legacyRow(plaintext: string, keyBase64: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyBase64, 'base64'), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { ciphertext, iv, authTag: cipher.getAuthTag() };
}

describe('SecretCipher — AES-256-GCM at rest', () => {
  it('round-trips a secret', () => {
    const cipher = new SecretCipher(KEY);
    const secret = 'JBSWY3DPEHPK3PXP'; // sample base32 TOTP secret
    const enc = cipher.encrypt(secret);
    expect(enc.ciphertext.length).toBeGreaterThan(0);
    expect(enc.iv.length).toBe(12);
    expect(cipher.decrypt(enc)).toBe(secret);
  });

  it('uses a fresh IV per encryption (ciphertext differs)', () => {
    const cipher = new SecretCipher(KEY);
    const a = cipher.encrypt('JBSWY3DPEHPK3PXP');
    const b = cipher.encrypt('JBSWY3DPEHPK3PXP');
    expect(a.iv.equals(b.iv)).toBe(false);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
  });

  it('rejects a tampered auth tag', () => {
    const cipher = new SecretCipher(KEY);
    const enc = cipher.encrypt('JBSWY3DPEHPK3PXP');
    const tampered = { ...enc, authTag: randomBytes(enc.authTag.length) };
    expect(() => cipher.decrypt(tampered)).toThrow();
  });

  it('rejects a tampered ciphertext', () => {
    const cipher = new SecretCipher(KEY);
    const enc = cipher.encrypt('JBSWY3DPEHPK3PXP');
    const bad = Buffer.from(enc.ciphertext);
    bad[0] = bad[0]! ^ 0xff;
    expect(() => cipher.decrypt({ ...enc, ciphertext: bad })).toThrow();
  });

  it('refuses a key of the wrong length', () => {
    expect(() => new SecretCipher(Buffer.alloc(16).toString('base64'))).toThrow();
  });

  it('the stored ciphertext carries the id of the key it was written under', () => {
    const cipher = new SecretCipher(KEY);
    const enc = cipher.encrypt('JBSWY3DPEHPK3PXP');
    const header = enc.ciphertext.subarray(0, 12).toString('ascii');
    expect(header).toBe(`v2:${cipher.currentKeyId}:`);
    expect(cipher.keyIdOf(enc)).toBe(cipher.currentKeyId);
    expect(cipher.isCurrent(enc)).toBe(true);
  });

  it('the reader accepts a secret written under the previous key after rotation', () => {
    const before = new SecretCipher(OLD_KEY);
    const enc = before.encrypt('JBSWY3DPEHPK3PXP');
    const after = new SecretCipher(KEY, [OLD_KEY]);
    expect(after.decrypt(enc)).toBe('JBSWY3DPEHPK3PXP');
    expect(after.isCurrent(enc)).toBe(false);
  });

  it('reads a row with no key id under the current key or a previous key', () => {
    const cipher = new SecretCipher(KEY, [OLD_KEY]);
    expect(cipher.decrypt(legacyRow('UNDERCURRENTKEY2', KEY))).toBe('UNDERCURRENTKEY2');
    expect(cipher.decrypt(legacyRow('UNDERPREVIOUSKEY', OLD_KEY))).toBe('UNDERPREVIOUSKEY');
    expect(cipher.keyIdOf(legacyRow('X', KEY))).toBeNull();
    expect(cipher.isCurrent(legacyRow('X', KEY))).toBe(false);
  });

  it('names the key id when a secret was written under a key that is not configured', () => {
    const enc = new SecretCipher(OLD_KEY).encrypt('JBSWY3DPEHPK3PXP');
    const cipher = new SecretCipher(KEY);
    expect(() => cipher.decrypt(enc)).toThrow(EncryptionKeyUnknown);
    expect(() => cipher.decrypt(enc)).toThrow(new SecretCipher(OLD_KEY).currentKeyId);
    expect(() => cipher.decrypt(enc)).toThrow('MFA_SECRET_ENCRYPTION_KEY_PREVIOUS');
  });

  it('reads the current and previous keys from the environment', () => {
    expect(
      mfaKeysFromEnvironment({
        MFA_SECRET_ENCRYPTION_KEY: KEY,
        MFA_SECRET_ENCRYPTION_KEY_PREVIOUS: ` ${OLD_KEY} `,
      }),
    ).toEqual({ current: KEY, previous: [OLD_KEY] });
    expect(mfaKeysFromEnvironment({})).toEqual({ current: undefined, previous: [] });
  });

  it('safeEqual compares without leaking length-equal mismatches', () => {
    expect(safeEqual('abc123', 'abc123')).toBe(true);
    expect(safeEqual('abc123', 'abc124')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('SecretCipher — the GCM tag is the full 16 bytes', () => {
  it('reads a secret stored before the tag length was stated', () => {
    const iv = randomBytes(12);
    const writer = createCipheriv('aes-256-gcm', Buffer.from(KEY, 'base64'), iv);
    const ciphertext = Buffer.concat([writer.update('JBSWY3DPEHPK3PXP', 'utf8'), writer.final()]);
    expect(new SecretCipher(KEY).decrypt({ ciphertext, iv, authTag: writer.getAuthTag() })).toBe('JBSWY3DPEHPK3PXP');
  });

  it('refuses a shortened tag, even one cut from the genuine tag', () => {
    const cipher = new SecretCipher(KEY);
    const enc = cipher.encrypt('JBSWY3DPEHPK3PXP');
    for (const length of [4, 8, 12, 15]) {
      expect(() => cipher.decrypt({ ...enc, authTag: enc.authTag.subarray(0, length) })).toThrow();
    }
  });
});
