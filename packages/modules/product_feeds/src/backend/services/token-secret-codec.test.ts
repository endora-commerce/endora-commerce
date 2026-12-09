import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptFeedToken,
  encryptFeedToken,
  feedTokenKeyId,
  isFeedTokenEnvelope,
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

describe('feed token secret codec', () => {
  it('round-trips a token', () => {
    const token = randomBytes(32).toString('base64url');
    const envelope = encryptFeedToken(token, KEY);
    expect(envelope).not.toBeNull();
    expect(isFeedTokenEnvelope(envelope)).toBe(true);
    expect(decryptFeedToken(envelope, KEY)).toBe(token);
  });

  it('never writes the plaintext into the envelope', () => {
    const token = randomBytes(32).toString('base64url');
    const serialized = JSON.stringify(encryptFeedToken(token, KEY));
    expect(serialized).not.toContain(token);
  });

  it('produces a different ciphertext each time, so equal tokens are not linkable', () => {
    const token = randomBytes(32).toString('base64url');
    const a = encryptFeedToken(token, KEY);
    const b = encryptFeedToken(token, KEY);
    expect(a?.ct).not.toBe(b?.ct);
    expect(a?.iv).not.toBe(b?.iv);
  });

  it('returns null instead of throwing when no key is configured', () => {
    expect(encryptFeedToken('anything', undefined)).toBeNull();
    expect(encryptFeedToken('anything', '')).toBeNull();
  });

  it('returns null instead of throwing when the key is the wrong size', () => {
    expect(encryptFeedToken('anything', randomBytes(16).toString('base64'))).toBeNull();
  });

  it('returns null for an envelope written under a different key', () => {
    const envelope = encryptFeedToken('token', KEY);
    expect(decryptFeedToken(envelope, OTHER_KEY)).toBeNull();
  });

  it('returns null for a tampered ciphertext rather than a wrong plaintext', () => {
    const envelope = encryptFeedToken('token', KEY)!;
    const tampered = { ...envelope, ct: randomBytes(16).toString('base64') };
    expect(decryptFeedToken(tampered, KEY)).toBeNull();
  });

  it('returns null for anything that is not an envelope', () => {
    // Notably a bare string: unlike the settings codec there is no legacy
    // plaintext form here, so a string must not be mistaken for a token.
    expect(decryptFeedToken('a-plain-string', KEY)).toBeNull();
    expect(decryptFeedToken(null, KEY)).toBeNull();
    expect(decryptFeedToken(undefined, KEY)).toBeNull();
    expect(decryptFeedToken({ v: 2, alg: 'aes-256-gcm', iv: '', ct: '', tag: '' }, KEY)).toBeNull();
  });

  it('returns null when a readable envelope meets a missing key', () => {
    const envelope = encryptFeedToken('token', KEY);
    expect(decryptFeedToken(envelope, undefined)).toBeNull();
  });

  it('the envelope carries the id of the key it was written under', () => {
    const envelope = encryptFeedToken('token', KEY)!;
    expect(envelope.kid).toMatch(/^[0-9a-f]{8}$/);
    expect(feedTokenKeyId(envelope)).toBe(envelope.kid);
  });

  it('the reader accepts a token written under the previous key after rotation', () => {
    const envelope = encryptFeedToken('token', KEY);
    expect(decryptFeedToken(envelope, OTHER_KEY, [KEY])).toBe('token');
  });

  it('reads an envelope with no key id under the current key or a previous key', () => {
    const { kid: _dropped, ...legacy } = encryptFeedToken('token', KEY)!;
    expect(decryptFeedToken(legacy, KEY)).toBe('token');
    expect(decryptFeedToken(legacy, OTHER_KEY, [KEY])).toBe('token');
  });
});

describe('feed token secret codec — the GCM tag is the full 16 bytes', () => {
  it('reads a token stored before the tag length was stated', () => {
    const iv = randomBytes(12);
    const writer = createCipheriv('aes-256-gcm', Buffer.from(KEY, 'base64'), iv);
    const ct = Buffer.concat([writer.update('stored-token', 'utf8'), writer.final()]);
    const envelope = { v: 1, alg: 'aes-256-gcm', iv: iv.toString('base64'), ct: ct.toString('base64'), tag: writer.getAuthTag().toString('base64') };
    expect(decryptFeedToken(envelope, KEY)).toBe('stored-token');
  });

  it('reads nothing from a shortened tag, even one cut from the genuine tag', () => {
    const envelope = encryptFeedToken('token', KEY)!;
    for (const length of [4, 8, 12, 15]) {
      const tag = Buffer.from(envelope.tag, 'base64').subarray(0, length).toString('base64');
      expect(decryptFeedToken({ ...envelope, tag }, KEY)).toBeNull();
    }
  });
});
