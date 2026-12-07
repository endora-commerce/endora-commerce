import { describe, expect, it } from 'vitest';
import { createCipheriv, randomBytes } from 'crypto';
import {
  SecretCipher,
  safeEqual,
} from './secret-cipher.js';

const KEY = randomBytes(32).toString('base64');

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
