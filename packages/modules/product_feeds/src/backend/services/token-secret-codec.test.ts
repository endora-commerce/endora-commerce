import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { EncryptionKeyRing } from '@endora-commerce/platform/kernel';
import {
  decryptFeedToken,
  encryptFeedToken,
  feedTokenKeyId,
  feedTokenKeyRing,
  isFeedTokenEnvelope,
  reencryptFeedToken,
} from './token-secret-codec.js';

/**
 * The codec that makes a feed's link re-readable.
 *
 * The property that matters is the one on the failure side: **nothing here
 * throws**. This copy of the token is a convenience for the admin screen, not
 * the thing that authorizes the public route, so every unreadable case has to
 * degrade to "show the masked form" rather than take the feed page down.
 */

const KEY = randomBytes(32).toString('base64');
const OTHER_KEY = randomBytes(32).toString('base64');
const FEED = { feedId: '3f0c9a52-1d7e-4b8a-9c6d-2e4f6a8b0c1d' } as const;
const OTHER_FEED = { feedId: '8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d' } as const;

/** An envelope as the writer before 0.115.0 produced it: `v: 1`, bound to no feed. */
function previousFormat(token: string, key: string, withKid = true) {
  const sealed = EncryptionKeyRing.create({
    variable: 'SETTINGS_SECRET_ENCRYPTION_KEY',
    current: key,
  }).encrypt(token);
  return {
    v: 1,
    alg: 'aes-256-gcm',
    ...(withKid ? { kid: sealed.keyId } : {}),
    iv: sealed.iv.toString('base64'),
    ct: sealed.ct.toString('base64'),
    tag: sealed.tag.toString('base64'),
  };
}

describe('feed token secret codec', () => {
  it('round-trips a token', () => {
    const token = randomBytes(32).toString('base64url');
    const envelope = encryptFeedToken(token, FEED, KEY);
    expect(envelope).not.toBeNull();
    expect(isFeedTokenEnvelope(envelope)).toBe(true);
    expect(decryptFeedToken(envelope, FEED, KEY)).toBe(token);
  });

  it('never writes the plaintext into the envelope', () => {
    const token = randomBytes(32).toString('base64url');
    const serialized = JSON.stringify(encryptFeedToken(token, FEED, KEY));
    expect(serialized).not.toContain(token);
  });

  it('produces a different ciphertext each time, so equal tokens are not linkable', () => {
    const token = randomBytes(32).toString('base64url');
    const a = encryptFeedToken(token, FEED, KEY);
    const b = encryptFeedToken(token, FEED, KEY);
    expect(a?.ct).not.toBe(b?.ct);
    expect(a?.iv).not.toBe(b?.iv);
  });

  it('returns null instead of throwing when no key is configured', () => {
    expect(encryptFeedToken('anything', FEED, undefined)).toBeNull();
    expect(encryptFeedToken('anything', FEED, '')).toBeNull();
  });

  it('returns null instead of throwing when the key is the wrong size', () => {
    expect(encryptFeedToken('anything', FEED, randomBytes(16).toString('base64'))).toBeNull();
  });

  it('returns null for an envelope written under a different key', () => {
    const envelope = encryptFeedToken('token', FEED, KEY);
    expect(decryptFeedToken(envelope, FEED, OTHER_KEY)).toBeNull();
  });

  it('returns null for a tampered ciphertext rather than a wrong plaintext', () => {
    const envelope = encryptFeedToken('token', FEED, KEY)!;
    const tampered = { ...envelope, ct: randomBytes(16).toString('base64') };
    expect(decryptFeedToken(tampered, FEED, KEY)).toBeNull();
  });

  it('returns null for anything that is not an envelope', () => {
    // Notably a bare string: unlike the settings codec there is no legacy
    // plaintext form here, so a string must not be mistaken for a token.
    expect(decryptFeedToken('a-plain-string', FEED, KEY)).toBeNull();
    expect(decryptFeedToken(null, FEED, KEY)).toBeNull();
    expect(decryptFeedToken(undefined, FEED, KEY)).toBeNull();
    expect(decryptFeedToken({ v: 2, alg: 'aes-256-gcm', iv: '', ct: '', tag: '' }, FEED, KEY)).toBeNull();
    expect(decryptFeedToken({ v: 3, alg: 'aes-256-gcm', iv: '', ct: '', tag: '' }, FEED, KEY)).toBeNull();
  });

  it('returns null when a readable envelope meets a missing key', () => {
    const envelope = encryptFeedToken('token', FEED, KEY);
    expect(decryptFeedToken(envelope, FEED, undefined)).toBeNull();
  });

  it('the envelope carries the id of the key it was written under', () => {
    const envelope = encryptFeedToken('token', FEED, KEY)!;
    expect(envelope.kid).toMatch(/^[0-9a-f]{8}$/);
    expect(feedTokenKeyId(envelope)).toBe(envelope.kid);
  });

  it('the reader accepts a token written under the previous key after rotation', () => {
    const envelope = encryptFeedToken('token', FEED, KEY);
    expect(decryptFeedToken(envelope, FEED, OTHER_KEY, [KEY])).toBe('token');
  });

  it('writes the bound format: v 2 with the key id', () => {
    expect(encryptFeedToken('token', FEED, KEY)).toMatchObject({ v: 2, alg: 'aes-256-gcm' });
  });
});

describe('feed token secret codec — a token opens only for the feed it is stored on', () => {
  it('reads nothing from a token copied onto another feed', () => {
    const envelope = encryptFeedToken('token', FEED, KEY);
    expect(decryptFeedToken(envelope, OTHER_FEED, KEY)).toBeNull();
  });

  it('reads nothing from a bound token relabelled as the previous format', () => {
    const envelope = encryptFeedToken('token', FEED, KEY)!;
    expect(decryptFeedToken({ ...envelope, v: 1 }, FEED, KEY)).toBeNull();
  });

  it('still reads a token in the previous format, on any feed', () => {
    const old = previousFormat('token', KEY);
    expect(decryptFeedToken(old, FEED, KEY)).toBe('token');
    expect(decryptFeedToken(old, OTHER_FEED, KEY)).toBe('token');
  });

  it('reads a previous-format envelope with no key id under the current key or a previous key', () => {
    const legacy = previousFormat('token', KEY, false);
    expect(decryptFeedToken(legacy, FEED, KEY)).toBe('token');
    expect(decryptFeedToken(legacy, FEED, OTHER_KEY, [KEY])).toBe('token');
  });

  it('refuses to seal for an empty feed id or one holding a colon', () => {
    expect(() => encryptFeedToken('token', { feedId: '' }, KEY)).toThrow();
    expect(() => encryptFeedToken('token', { feedId: 'a:b' }, KEY)).toThrow();
  });
});

describe('feed token secret codec — re-encryption', () => {
  const ring = feedTokenKeyRing(KEY, [OTHER_KEY])!;

  it('moves a previous-format token under the current key to the bound format', () => {
    const result = reencryptFeedToken(previousFormat('token', KEY), FEED, ring);
    expect(result.verdict).toBe('reencrypted');
    if (result.verdict !== 'reencrypted') return;
    expect(result.value).toMatchObject({ v: 2, kid: ring.currentKeyId });
    expect(decryptFeedToken(result.value, FEED, KEY)).toBe('token');
    expect(decryptFeedToken(result.value, OTHER_FEED, KEY)).toBeNull();
  });

  it('moves a bound token under a previous key to the current key', () => {
    const result = reencryptFeedToken(encryptFeedToken('token', FEED, OTHER_KEY), FEED, ring);
    expect(result.verdict).toBe('reencrypted');
  });

  it('leaves a bound token under the current key alone, and skips a missing one', () => {
    expect(reencryptFeedToken(encryptFeedToken('token', FEED, KEY), FEED, ring).verdict).toBe(
      'already-current',
    );
    expect(reencryptFeedToken(null, FEED, ring).verdict).toBe('skipped');
  });

  it('reports a token moved from another feed as unreadable', () => {
    const moved = encryptFeedToken('token', OTHER_FEED, OTHER_KEY);
    expect(reencryptFeedToken(moved, FEED, ring).verdict).toBe('unreadable');
  });

  it('reports a previous-format token on a feed id it cannot be bound to as unreadable', () => {
    const result = reencryptFeedToken(previousFormat('token', KEY), { feedId: '' }, ring);
    expect(result.verdict).toBe('unreadable');
    if (result.verdict !== 'unreadable') return;
    expect(result.reason).toBe(
      'its location cannot be bound: A feed id must be non-empty and hold no \':\' (got "").',
    );
  });

  it('reports a token whose re-encryption does not read back as unreadable', () => {
    /** A ring writing values whose tag does not match, as a damaged write would. */
    const damaging = Object.assign(Object.create(ring) as EncryptionKeyRing, {
      encrypt(plaintext: string, aad?: Buffer) {
        const written = ring.encrypt(plaintext, aad);
        const tag = Buffer.from(written.tag);
        tag[0] = tag[0]! ^ 0x01;
        return { ...written, tag };
      },
    });
    for (const stored of [previousFormat('token', KEY), encryptFeedToken('token', FEED, OTHER_KEY)]) {
      const result = reencryptFeedToken(stored, FEED, damaging);
      expect(result.verdict).toBe('unreadable');
      if (result.verdict !== 'unreadable') return;
      expect(result.reason).toBe(
        `its re-encryption under the key with id "${ring.currentKeyId}" does not read back`,
      );
    }
  });
});

describe('feed token secret codec — the GCM tag is the full 16 bytes', () => {
  it('reads a token stored before the tag length was stated', () => {
    const iv = randomBytes(12);
    const writer = createCipheriv('aes-256-gcm', Buffer.from(KEY, 'base64'), iv);
    const ct = Buffer.concat([writer.update('stored-token', 'utf8'), writer.final()]);
    const envelope = { v: 1, alg: 'aes-256-gcm', iv: iv.toString('base64'), ct: ct.toString('base64'), tag: writer.getAuthTag().toString('base64') };
    expect(decryptFeedToken(envelope, FEED, KEY)).toBe('stored-token');
  });

  it('reads nothing from a shortened tag, even one cut from the genuine tag', () => {
    const envelope = encryptFeedToken('token', FEED, KEY)!;
    for (const length of [4, 8, 12, 15]) {
      const tag = Buffer.from(envelope.tag, 'base64').subarray(0, length).toString('base64');
      expect(decryptFeedToken({ ...envelope, tag }, FEED, KEY)).toBeNull();
    }
  });
});
