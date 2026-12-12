import {
  ENCRYPTION_KEY_ID_RE,
  EncryptionKeyRing,
  unreadableReason,
} from '@endora-commerce/platform/kernel';

/**
 * Recoverable storage for a feed's access token.
 *
 * The cipher is the kernel's `EncryptionKeyRing` (AES-256-GCM, key ids,
 * previous keys); what this file owns is the stored envelope and the feed a
 * token is bound to. It reads the settings codec's key,
 * `SETTINGS_SECRET_ENCRYPTION_KEY` (base64, 32 bytes), so there is no new
 * secret to provision, and writes the same envelope shape as the settings and
 * credentials codecs.
 *
 * Two differences from the credentials codec, both because the caller is
 * different:
 *
 *  - **There is no legacy plaintext form.** A feed token was never stored as a
 *    string, so `decryptFeedToken` accepts only an envelope.
 *  - **Nothing here fails the request.** A token that cannot be decrypted — no
 *    key configured, key rotated, envelope written by a different deployment or
 *    for a different feed — means the admin falls back to the masked display it
 *    had before. Refusing to render the feed page over an unreadable
 *    *convenience* copy would turn a display problem into an outage, and
 *    `token_hash` (the thing that actually authorizes) is unaffected either way.
 *
 * Key id: an envelope carries `kid`, the id of the key it was written under,
 * and the reader accepts the current key plus every key in
 * `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`.
 *
 * Location: an envelope written today (`v: 2`) is bound to the feed it is
 * stored on — the AES-GCM additional authenticated data is
 * `product_feeds:<feed id>:token_secret` — so a token copied onto another feed
 * does not open there, exactly as a damaged one does not. `v: 2` always records
 * `kid`. An envelope written before 0.115.0 (`v: 1`, with or without `kid`) is
 * bound to nothing and keeps reading; nothing writes `v: 1` any more, and
 * `product_feeds reencrypt-secrets` moves those tokens to `v: 2`. Duplicating a
 * feed issues the copy a token of its own, sealed for the copy.
 */

const ALGORITHM = 'aes-256-gcm';
const VARIABLE = 'SETTINGS_SECRET_ENCRYPTION_KEY';

/** An envelope written before 0.115.0: bound to no feed. */
export interface FeedTokenEnvelopeV1 {
  v: 1;
  alg: typeof ALGORITHM;
  /** Id of the key the token was written under; absent on envelopes written before key ids. */
  kid?: string;
  iv: string;
  ct: string;
  tag: string;
}

/** An envelope bound to the feed it was written for. */
export interface FeedTokenEnvelopeV2 {
  v: 2;
  alg: typeof ALGORITHM;
  /** Id of the key the token was written under. */
  kid: string;
  iv: string;
  ct: string;
  tag: string;
}

export type FeedTokenEnvelope = FeedTokenEnvelopeV1 | FeedTokenEnvelopeV2;

/** The feed a token is stored on (`product_feeds.token_secret` of that row). */
export interface FeedTokenLocation {
  readonly feedId: string;
}

function feedTokenAad(location: FeedTokenLocation): Buffer {
  const id = location.feedId;
  if (id.length === 0 || id.includes(':')) {
    throw new Error(`A feed id must be non-empty and hold no ':' (got "${id}").`);
  }
  return Buffer.from(`product_feeds:${id}:token_secret`, 'utf8');
}

function hasEnvelopeFields(v: Record<string, unknown>): boolean {
  return (
    v['alg'] === ALGORITHM &&
    typeof v['iv'] === 'string' &&
    typeof v['ct'] === 'string' &&
    typeof v['tag'] === 'string'
  );
}

/** Either envelope format: `v: 1` (key id optional) or `v: 2` (key id required). */
export function isFeedTokenEnvelope(value: unknown): value is FeedTokenEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  const kid = v['kid'];
  const kidValid = typeof kid === 'string' && ENCRYPTION_KEY_ID_RE.test(kid);
  if (v['v'] === 1) return (kid === undefined || kidValid) && hasEnvelopeFields(v);
  if (v['v'] === 2) return kidValid && hasEnvelopeFields(v);
  return false;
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

function sealWith(
  ring: EncryptionKeyRing,
  token: string,
  location: FeedTokenLocation,
): FeedTokenEnvelopeV2 {
  const sealed = ring.encrypt(token, feedTokenAad(location));
  return {
    v: 2,
    alg: ALGORITHM,
    kid: sealed.keyId,
    iv: sealed.iv.toString('base64'),
    ct: sealed.ct.toString('base64'),
    tag: sealed.tag.toString('base64'),
  };
}

function openWith(
  ring: EncryptionKeyRing,
  stored: FeedTokenEnvelope,
  location: FeedTokenLocation,
): string {
  return ring.decrypt({
    keyId: stored.kid ?? null,
    iv: Buffer.from(stored.iv, 'base64'),
    ct: Buffer.from(stored.ct, 'base64'),
    tag: Buffer.from(stored.tag, 'base64'),
    ...(stored.v === 2 ? { aad: feedTokenAad(location) } : {}),
  });
}

/**
 * Encrypts the plaintext token for the feed it is stored on, or returns `null`
 * when no usable key is configured.
 *
 * Null rather than a throw: issuing a token must keep working on a deployment
 * that has not provisioned the encryption key. Such a feed simply behaves the
 * way every feed did before this existed — the URL is shown once and then
 * masked.
 */
export function encryptFeedToken(
  token: string,
  location: FeedTokenLocation,
  keyBase64: string | undefined,
): FeedTokenEnvelopeV2 | null {
  const ring = feedTokenKeyRing(keyBase64);
  return ring ? sealWith(ring, token, location) : null;
}

/**
 * The plaintext token, or `null` for anything that is not readable right now —
 * including a `v: 2` envelope read for a feed other than the one it was written
 * for.
 */
export function decryptFeedToken(
  stored: unknown,
  location: FeedTokenLocation,
  keyBase64: string | undefined,
  previousKeys: string | readonly string[] = [],
): string | null {
  if (!isFeedTokenEnvelope(stored)) return null;
  const ring = feedTokenKeyRing(keyBase64, previousKeys);
  if (!ring) return null;
  try {
    return openWith(ring, stored, location);
  } catch {
    // A failed auth tag or an unknown key id means the envelope was written
    // under a key this deployment no longer holds, or for another feed. The
    // masked fallback is the honest answer; a 500 here would be a worse one.
    return null;
  }
}

/** The key id an envelope records, or `null` for anything else (including an envelope without one). */
export function feedTokenKeyId(stored: unknown): string | null {
  return isFeedTokenEnvelope(stored) ? (stored.kid ?? null) : null;
}

export type FeedTokenReencryption =
  | { readonly verdict: 'reencrypted'; readonly value: FeedTokenEnvelopeV2 }
  | { readonly verdict: 'already-current' | 'skipped' }
  | { readonly verdict: 'unreadable'; readonly reason: string };

/**
 * Judge one stored token against the ring and, unless it is already in the
 * current format under the current key, produce its re-encryption bound to
 * `location`. A `v: 1` envelope is re-encrypted even under the current key, so
 * it moves to the current format. A re-encryption that does not open for
 * `location` to the same token is `unreadable`, so the caller keeps the stored
 * value.
 */
export function reencryptFeedToken(
  stored: unknown,
  location: FeedTokenLocation,
  ring: EncryptionKeyRing,
): FeedTokenReencryption {
  if (!isFeedTokenEnvelope(stored)) return { verdict: 'skipped' };
  if (stored.v === 2 && ring.isCurrent(stored.kid)) return { verdict: 'already-current' };
  // Checked before anything is sealed, so a token stored where nothing can be
  // bound is reported and the run carries on rather than stopping part-way.
  const unbindable = unbindableReason(location);
  if (unbindable) return { verdict: 'unreadable', reason: unbindable };
  let token: string;
  try {
    token = openWith(ring, stored, location);
  } catch (err) {
    return { verdict: 'unreadable', reason: unreadableReason(err, stored.kid) };
  }
  const value = sealWith(ring, token, location);
  let readBack: string | null;
  try {
    readBack = openWith(ring, value, location);
  } catch {
    readBack = null;
  }
  if (readBack !== token) {
    return {
      verdict: 'unreadable',
      reason: `its re-encryption under the key with id "${value.kid}" does not read back`,
    };
  }
  return { verdict: 'reencrypted', value };
}

/** Why a location cannot be bound, or `null` when it can. */
function unbindableReason(location: FeedTokenLocation): string | null {
  try {
    feedTokenAad(location);
    return null;
  } catch (err) {
    return `its location cannot be bound: ${err instanceof Error ? err.message : String(err)}`;
  }
}
