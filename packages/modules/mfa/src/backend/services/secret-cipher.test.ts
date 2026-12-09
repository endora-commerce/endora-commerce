import { describe, expect, it } from 'vitest';
import { createCipheriv, randomBytes } from 'crypto';
import { EncryptionKeyRing, EncryptionKeyUnknown } from '@endora-commerce/platform/kernel';
import {
  SecretCipher,
  mfaKeysFromEnvironment,
  safeEqual,
} from './secret-cipher.js';

const KEY = randomBytes(32).toString('base64');
const OLD_KEY = randomBytes(32).toString('base64');
const HERE = { enrolmentId: '5f0c2a7e-3b1d-4e6f-8a9b-0c1d2e3f4a5b' };
const THERE = { enrolmentId: '9a8b7c6d-5e4f-4a3b-2c1d-0e9f8a7b6c5d' };

/** A row as the writer before key ids stored it: bare GCM output. */
function legacyRow(plaintext: string, keyBase64: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyBase64, 'base64'), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { ciphertext, iv, authTag: cipher.getAuthTag() };
}

/** A row as the writer before 0.115.0 stored it: `v2:<kid>:` and no binding to the row. */
function previousFormatRow(plaintext: string, keyBase64: string) {
  const sealed = EncryptionKeyRing.create({
    variable: 'MFA_SECRET_ENCRYPTION_KEY',
    current: keyBase64,
  }).encrypt(plaintext);
  return {
    ciphertext: Buffer.concat([Buffer.from(`v2:${sealed.keyId}:`, 'latin1'), sealed.ct]),
    iv: sealed.iv,
    authTag: sealed.tag,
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

describe('SecretCipher — AES-256-GCM at rest', () => {
  it('round-trips a secret', () => {
    const cipher = new SecretCipher(KEY);
    const secret = 'JBSWY3DPEHPK3PXP'; // sample base32 TOTP secret
    const enc = cipher.encrypt(secret, HERE);
    expect(enc.ciphertext.length).toBeGreaterThan(0);
    expect(enc.iv.length).toBe(12);
    expect(cipher.decrypt(enc, HERE)).toBe(secret);
  });

  it('uses a fresh IV per encryption (ciphertext differs)', () => {
    const cipher = new SecretCipher(KEY);
    const a = cipher.encrypt('JBSWY3DPEHPK3PXP', HERE);
    const b = cipher.encrypt('JBSWY3DPEHPK3PXP', HERE);
    expect(a.iv.equals(b.iv)).toBe(false);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
  });

  it('rejects a tampered auth tag', () => {
    const cipher = new SecretCipher(KEY);
    const enc = cipher.encrypt('JBSWY3DPEHPK3PXP', HERE);
    const tampered = { ...enc, authTag: randomBytes(enc.authTag.length) };
    expect(() => cipher.decrypt(tampered, HERE)).toThrow();
  });

  it('rejects a tampered ciphertext', () => {
    const cipher = new SecretCipher(KEY);
    const enc = cipher.encrypt('JBSWY3DPEHPK3PXP', HERE);
    const bad = Buffer.from(enc.ciphertext);
    bad[0] = bad[0]! ^ 0xff;
    expect(() => cipher.decrypt({ ...enc, ciphertext: bad }, HERE)).toThrow();
  });

  it('refuses a key of the wrong length', () => {
    expect(() => new SecretCipher(Buffer.alloc(16).toString('base64'))).toThrow();
  });

  it('the stored ciphertext carries the id of the key it was written under', () => {
    const cipher = new SecretCipher(KEY);
    const enc = cipher.encrypt('JBSWY3DPEHPK3PXP', HERE);
    const header = enc.ciphertext.subarray(0, 12).toString('ascii');
    expect(header).toBe(`v3:${cipher.currentKeyId}:`);
    expect(cipher.keyIdOf(enc)).toBe(cipher.currentKeyId);
    expect(cipher.isCurrent(enc)).toBe(true);
  });

  it('the reader accepts a secret written under the previous key after rotation', () => {
    const before = new SecretCipher(OLD_KEY);
    const enc = before.encrypt('JBSWY3DPEHPK3PXP', HERE);
    const after = new SecretCipher(KEY, [OLD_KEY]);
    expect(after.decrypt(enc, HERE)).toBe('JBSWY3DPEHPK3PXP');
    expect(after.isCurrent(enc)).toBe(false);
  });

  it('reads a row with no key id under the current key or a previous key', () => {
    const cipher = new SecretCipher(KEY, [OLD_KEY]);
    expect(cipher.decrypt(legacyRow('UNDERCURRENTKEY2', KEY), HERE)).toBe('UNDERCURRENTKEY2');
    expect(cipher.decrypt(legacyRow('UNDERPREVIOUSKEY', OLD_KEY), HERE)).toBe('UNDERPREVIOUSKEY');
    expect(cipher.keyIdOf(legacyRow('X', KEY))).toBeNull();
    expect(cipher.isCurrent(legacyRow('X', KEY))).toBe(false);
  });

  it('names the key id when a secret was written under a key that is not configured', () => {
    const enc = new SecretCipher(OLD_KEY).encrypt('JBSWY3DPEHPK3PXP', HERE);
    const cipher = new SecretCipher(KEY);
    expect(() => cipher.decrypt(enc, HERE)).toThrow(EncryptionKeyUnknown);
    expect(() => cipher.decrypt(enc, HERE)).toThrow(new SecretCipher(OLD_KEY).currentKeyId);
    expect(() => cipher.decrypt(enc, HERE)).toThrow('MFA_SECRET_ENCRYPTION_KEY_PREVIOUS');
  });

  it('a secret opens only with the enrolment it was written for, failing as a damaged one does', () => {
    const cipher = new SecretCipher(KEY);
    const enc = cipher.encrypt('JBSWY3DPEHPK3PXP', HERE);
    const flipped = Buffer.from(enc.authTag);
    flipped[0] = flipped[0]! ^ 0x01;
    const moved = failureOf(() => cipher.decrypt(enc, THERE));
    expect(moved).toBe(failureOf(() => cipher.decrypt({ ...enc, authTag: flipped }, HERE)));
  });

  it('refuses a current-format secret relabelled as the previous format, failing as a damaged one does', () => {
    const cipher = new SecretCipher(KEY, [OLD_KEY]);
    const enc = cipher.encrypt('JBSWY3DPEHPK3PXP', HERE);
    const header = enc.ciphertext.subarray(0, 12).toString('latin1');
    const relabelled = Buffer.concat([
      Buffer.from(header.replace(/^v3:/, 'v2:'), 'latin1'),
      enc.ciphertext.subarray(12),
    ]);
    expect(cipher.keyIdOf({ ...enc, ciphertext: relabelled })).toBe(cipher.currentKeyId);
    const flipped = Buffer.from(enc.authTag);
    flipped[0] = flipped[0]! ^ 0x01;
    const damaged = failureOf(() => cipher.decrypt({ ...enc, authTag: flipped }, HERE));
    expect(failureOf(() => cipher.decrypt({ ...enc, ciphertext: relabelled }, HERE))).toBe(damaged);
  });

  it('refuses a current-format secret with its prefix stripped, failing as a damaged one does', () => {
    const cipher = new SecretCipher(KEY, [OLD_KEY]);
    const enc = cipher.encrypt('JBSWY3DPEHPK3PXP', HERE);
    const bare = Buffer.from(enc.ciphertext.subarray(12));
    expect(cipher.keyIdOf({ ...enc, ciphertext: bare })).toBeNull();
    const flipped = Buffer.from(enc.authTag);
    flipped[0] = flipped[0]! ^ 0x01;
    const damaged = failureOf(() => cipher.decrypt({ ...enc, authTag: flipped }, HERE));
    expect(failureOf(() => cipher.decrypt({ ...enc, ciphertext: bare }, HERE))).toBe(damaged);
  });

  it('reads secrets in the previous formats for any enrolment', () => {
    const cipher = new SecretCipher(KEY, [OLD_KEY]);
    for (const location of [HERE, THERE]) {
      expect(cipher.decrypt(previousFormatRow('PREVIOUSFORMAT22', KEY), location)).toBe(
        'PREVIOUSFORMAT22',
      );
      expect(cipher.decrypt(previousFormatRow('PREVIOUSOLDKEY22', OLD_KEY), location)).toBe(
        'PREVIOUSOLDKEY22',
      );
      expect(cipher.decrypt(legacyRow('UNPREFIXEDSECRET', KEY), location)).toBe('UNPREFIXEDSECRET');
    }
  });

  it('a secret in the previous format under the current key is not current', () => {
    const cipher = new SecretCipher(KEY);
    const previous = previousFormatRow('PREVIOUSFORMAT22', KEY);
    expect(cipher.keyIdOf(previous)).toBe(cipher.currentKeyId);
    expect(cipher.isCurrent(previous)).toBe(false);
    expect(cipher.isCurrent(cipher.encrypt('PREVIOUSFORMAT22', HERE))).toBe(true);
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
    expect(new SecretCipher(KEY).decrypt({ ciphertext, iv, authTag: writer.getAuthTag() }, HERE)).toBe('JBSWY3DPEHPK3PXP');
  });

  it('refuses a shortened tag, even one cut from the genuine tag', () => {
    const cipher = new SecretCipher(KEY);
    const enc = cipher.encrypt('JBSWY3DPEHPK3PXP', HERE);
    for (const length of [4, 8, 12, 15]) {
      expect(() => cipher.decrypt({ ...enc, authTag: enc.authTag.subarray(0, length) }, HERE)).toThrow();
    }
  });
});
