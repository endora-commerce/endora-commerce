import {
  ENCRYPTION_KEY_ID_RE,
  EncryptionKeyRing,
  unreadableReason,
} from '@endora-commerce/platform/kernel';

/**
 * Recoverable storage for a feed's access token.
 *
 * This is a DELIBERATE, narrowed copy of
 * `credentials/services/secret-value-codec.ts`, which is itself a sanctioned
 * copy of the settings module's. Importing another module's private codec would
 * couple the two (Principle I) and break independent removability; ~60 LOC of
 * duplication is the constitution-preferred trade (Principle IV). All three
 * read the SAME env key `SETTINGS_SECRET_ENCRYPTION_KEY` (base64, 32 bytes), so
 * there is no new secret to provision and the envelopes are interchangeable.
 *
 * Two differences from the credentials codec, both because the caller is
 * different:
 *
 *  - **There is no legacy plaintext form.** A feed token was never stored as a
 *    string, so `decryptFeedToken` accepts only an envelope.
 *  - **Nothing here fails the request.** A token that cannot be decrypted — no
 *    key configured, key rotated, envelope written by a different deployment —
 *    means the admin falls back to the masked display it had before. Refusing
 *    to render the feed page over an unreadable *convenience* copy would turn a
 *    display problem into an outage, and `token_hash` (the thing that actually
 *    authorizes) is unaffected either way.
 */

const ALGORITHM = 'aes-256-gcm';
const VARIABLE = 'SETTINGS_SECRET_ENCRYPTION_KEY';

/**
 * Key id: an envelope written today carries `kid`, the id of the key it was
 * written under, and the reader accepts the current key plus every key in
 * `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS` (the kernel's `EncryptionKeyRing`).
 * `product_feeds reencrypt-secrets` moves every stored token onto the current key.
 */
export interface FeedTokenEnvelope {
  v: 1;
  alg: typeof ALGORITHM;
  /** Id of the key the token was written under; absent on envelopes written before key ids. */
  kid?: string;
  iv: string;
  ct: string;
  tag: string;
}

export function isFeedTokenEnvelope(value: unknown): value is FeedTokenEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    v['v'] === 1 &&
    v['alg'] === ALGORITHM &&
    (v['kid'] === undefined || (typeof v['kid'] === 'string' && ENCRYPTION_KEY_ID_RE.test(v['kid']))) &&
    typeof v['iv'] === 'string' &&
    typeof v['ct'] === 'string' &&
    typeof v['tag'] === 'string'
  );
}

/** The ring for the current and previous keys, or `null` when no usable key is configured. */
export function feedTokenKeyRing(
  keyBase64: string | undefined,
  previousKeys: string | readonly string[] = [],
): EncryptionKeyRing | null {
  if (!keyBase64) return null;
  try {
    return EncryptionKeyRing.create({ variable: VARIABLE, current: keyBase64, previous: previousKeys });
  } catch {
    return null;
  }
}

function sealWith(ring: EncryptionKeyRing, token: string): FeedTokenEnvelope {
  const sealed = ring.encrypt(token);
  return {
    v: 1,
    alg: ALGORITHM,
    kid: sealed.keyId,
    iv: sealed.iv.toString('base64'),
    ct: sealed.ct.toString('base64'),
    tag: sealed.tag.toString('base64'),
  };
}

function openWith(ring: EncryptionKeyRing, stored: FeedTokenEnvelope): string {
  return ring.decrypt({
    keyId: stored.kid ?? null,
    iv: Buffer.from(stored.iv, 'base64'),
    ct: Buffer.from(stored.ct, 'base64'),
    tag: Buffer.from(stored.tag, 'base64'),
  });
}

/**
 * Encrypts the plaintext token, or returns `null` when no usable key is
 * configured.
 *
 * Null rather than a throw: issuing a token must keep working on a deployment
 * that has not provisioned the encryption key. Such a feed simply behaves the
 * way every feed did before this existed — the URL is shown once and then
 * masked.
 */
export function encryptFeedToken(
  token: string,
  keyBase64: string | undefined,
): FeedTokenEnvelope | null {
  const ring = feedTokenKeyRing(keyBase64);
  return ring ? sealWith(ring, token) : null;
}

/** The plaintext token, or `null` for anything that is not readable right now. */
export function decryptFeedToken(
  stored: unknown,
  keyBase64: string | undefined,
  previousKeys: string | readonly string[] = [],
): string | null {
  if (!isFeedTokenEnvelope(stored)) return null;
  const ring = feedTokenKeyRing(keyBase64, previousKeys);
  if (!ring) return null;
  try {
    return openWith(ring, stored);
  } catch {
    // A failed auth tag or an unknown key id means the envelope was written
    // under a key this deployment no longer holds. The masked fallback is the
    // honest answer; a 500 here would be a worse one.
    return null;
  }
}

/** The key id an envelope records, or `null` for anything else (including an envelope without one). */
export function feedTokenKeyId(stored: unknown): string | null {
  return isFeedTokenEnvelope(stored) ? (stored.kid ?? null) : null;
}

export type FeedTokenReencryption =
  | { readonly verdict: 'reencrypted'; readonly value: FeedTokenEnvelope }
  | { readonly verdict: 'already-current' | 'skipped' }
  | { readonly verdict: 'unreadable'; readonly reason: string };

/** Judge one stored token against the ring and, unless it is current, produce its re-encryption. */
export function reencryptFeedToken(stored: unknown, ring: EncryptionKeyRing): FeedTokenReencryption {
  if (!isFeedTokenEnvelope(stored)) return { verdict: 'skipped' };
  if (ring.isCurrent(stored.kid)) return { verdict: 'already-current' };
  let token: string;
  try {
    token = openWith(ring, stored);
  } catch (err) {
    return { verdict: 'unreadable', reason: unreadableReason(err, stored.kid) };
  }
  return { verdict: 'reencrypted', value: sealWith(ring, token) };
}
