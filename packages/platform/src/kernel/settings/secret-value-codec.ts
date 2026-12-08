import {
  EncryptionKeyInvalid,
  EncryptionKeyRing,
  ENCRYPTION_KEY_ID_RE,
  unreadableReason,
} from '../crypto/encryption-key-ring.js';

/**
 * Secret-value codec for the Settings `secret` value type (feature 043,
 * FR-021 / research §R10).
 *
 * Written values are AES-256-GCM-encrypted into a JSON envelope stored in the
 * existing JSONB value columns; the 32-byte key comes from the
 * `SETTINGS_SECRET_ENCRYPTION_KEY` env var (base64), mirroring the MFA
 * module's key format. The codec is deliberately settings-local: importing
 * mfa's module-private SecretCipher would couple the two modules
 * (Principle I), and ~50 LOC of duplication is the constitution-preferred
 * trade (Principle IV).
 *
 * Key id: an envelope written today carries `kid`, the id of the key it was
 * written under (see `../crypto/encryption-key-ring.ts`). The reader accepts
 * the current key and every key in `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`,
 * so the key can be changed without making stored values unreadable; an
 * envelope written before key ids existed has no `kid` and is tried under the
 * current key, then each previous one. `settings reencrypt-secrets` moves every
 * stored value onto the current key.
 *
 * Location: an envelope written today (`v: 2`) is bound to the place it is
 * stored — the AES-GCM additional authenticated data is the
 * {@link SecretValueLocation} it was written for — so a value copied into
 * another setting, another tier or another sales channel's row does not open
 * there, and fails exactly as a damaged value does. `v: 2` always records
 * `kid`. An envelope written before 0.115.0 (`v: 1`, with or without `kid`) is
 * bound to nothing and keeps reading wherever it is; nothing writes `v: 1` any
 * more, and `settings reencrypt-secrets` moves those values to `v: 2`.
 *
 * Legacy tolerance: values stored as plain strings (pre-043 secrets such as
 * `search.llm.embedder_api_key`) are returned as-is on read and re-encrypted
 * on the next write. There is NO plaintext fallback on write — encrypting
 * without a key throws {@link SecretKeyMissing}.
 */

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32;
const VARIABLE = 'SETTINGS_SECRET_ENCRYPTION_KEY';

/** An envelope written before 0.115.0: bound to no location. */
export interface SecretEnvelopeV1 {
  v: 1;
  alg: typeof ALGORITHM;
  /** Id of the key the value was written under; absent on envelopes written before key ids. */
  kid?: string;
  iv: string;
  ct: string;
  tag: string;
}

/** An envelope bound to the {@link SecretValueLocation} it was written for. */
export interface SecretEnvelopeV2 {
  v: 2;
  alg: typeof ALGORITHM;
  /** Id of the key the value was written under. */
  kid: string;
  iv: string;
  ct: string;
  tag: string;
}

export type SecretEnvelope = SecretEnvelopeV1 | SecretEnvelopeV2;

/**
 * Where a secret value is stored, which is what a `v: 2` envelope is bound to.
 *
 * - `global` — `settings.global_value` of the setting;
 * - `channel` — the `setting_values` row of the setting for one sales channel;
 * - `default` — `settings.default_value` (nothing writes an envelope there);
 * - `cache` — the settings cache entry for the setting and a channel, or the
 *   platform-wide entry (`salesChannelId: null`).
 *
 * The setting is named by its code and the channel by its id: both are stable
 * for the life of the value, while a channel's code can be renamed.
 */
export type SecretValueLocation =
  | { readonly tier: 'global'; readonly settingCode: string }
  | { readonly tier: 'channel'; readonly settingCode: string; readonly salesChannelId: string }
  | { readonly tier: 'default'; readonly settingCode: string }
  | {
      readonly tier: 'cache';
      readonly settingCode: string;
      readonly salesChannelId: string | null;
    };

/** Seal a plaintext for one location. */
export type SecretValueSealer = (
  plaintext: string,
  location: SecretValueLocation,
) => SecretEnvelopeV2;

export class SecretKeyMissing extends Error {
  override readonly name = 'SecretKeyMissing';
  readonly code = 'SETTING_SECRET_KEY_MISSING' as const;
  constructor() {
    super(
      'SETTINGS_SECRET_ENCRYPTION_KEY is not configured — secret settings cannot be processed.',
    );
  }
}

/**
 * The encryption key is present but not a valid AES-256 key (must decode to
 * exactly 32 bytes). Carries the same error code as {@link SecretKeyMissing} so
 * callers surface a clear 5xx instead of a bare "Internal server error".
 */
export class SecretKeyInvalid extends Error {
  override readonly name = 'SecretKeyInvalid';
  readonly code = 'SETTING_SECRET_KEY_MISSING' as const;
  constructor(actualBytes: number) {
    super(
      `SETTINGS_SECRET_ENCRYPTION_KEY is misconfigured — it must decode to ${KEY_LENGTH} bytes ` +
        `(got ${actualBytes}). Set it to 32 random bytes, base64-encoded (e.g. \`openssl rand -base64 32\`).`,
    );
  }
}

/**
 * The ring for the current key and the previous ones. An unusable current key
 * keeps the errors this codec has always thrown; a malformed previous key is an
 * `EncryptionKeyInvalid` naming `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`.
 */
export function settingsSecretKeyRing(
  keyBase64: string | undefined,
  previousKeys: string | readonly string[] = [],
): EncryptionKeyRing {
  if (!keyBase64) throw new SecretKeyMissing();
  try {
    return EncryptionKeyRing.create({ variable: VARIABLE, current: keyBase64, previous: previousKeys });
  } catch (err) {
    if (err instanceof EncryptionKeyInvalid && err.variable === VARIABLE) {
      throw new SecretKeyInvalid(err.actualBytes);
    }
    throw err;
  }
}

/** The additional authenticated data of a location. */
function secretValueAad(location: SecretValueLocation): Buffer {
  const parts: readonly string[] =
    location.tier === 'global'
      ? ['settings', location.settingCode, 'global_value']
      : location.tier === 'default'
        ? ['settings', location.settingCode, 'default_value']
        : location.tier === 'channel'
          ? ['setting_values', location.settingCode, location.salesChannelId, 'value']
          : ['settings_cache', location.settingCode, location.salesChannelId ?? 'platform'];
  for (const part of parts) {
    if (part.length === 0 || part.includes(':')) {
      throw new Error(
        `A secret value location component must be non-empty and hold no ':' (got "${part}").`,
      );
    }
  }
  return Buffer.from(parts.join(':'), 'utf8');
}

function hasEnvelopeFields(v: Record<string, unknown>): boolean {
  return (
    v['alg'] === ALGORITHM &&
    typeof v['iv'] === 'string' &&
    typeof v['ct'] === 'string' &&
    typeof v['tag'] === 'string'
  );
}

function isSecretEnvelopeV1(value: unknown): value is SecretEnvelopeV1 {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    v['v'] === 1 &&
    (v['kid'] === undefined || (typeof v['kid'] === 'string' && ENCRYPTION_KEY_ID_RE.test(v['kid']))) &&
    hasEnvelopeFields(v)
  );
}

function isSecretEnvelopeV2(value: unknown): value is SecretEnvelopeV2 {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    v['v'] === 2 &&
    typeof v['kid'] === 'string' &&
    ENCRYPTION_KEY_ID_RE.test(v['kid']) &&
    hasEnvelopeFields(v)
  );
}

/** Either envelope format: `v: 1` (key id optional) or `v: 2` (key id required). */
export function isSecretEnvelope(value: unknown): value is SecretEnvelope {
  return isSecretEnvelopeV1(value) || isSecretEnvelopeV2(value);
}

/**
 * A sealer under the current key. The key is checked here, once — a missing key
 * throws {@link SecretKeyMissing} and a malformed one {@link SecretKeyInvalid} —
 * so a write to several locations fails before any of them is sealed.
 */
export function createSecretValueSealer(keyBase64: string | undefined): SecretValueSealer {
  const ring = settingsSecretKeyRing(keyBase64);
  return (plaintext, location) => sealWith(ring, plaintext, location);
}

/** Encrypt a plaintext for the location it is about to be stored at. */
export function encryptSecretValue(
  plaintext: string,
  location: SecretValueLocation,
  keyBase64: string | undefined,
): SecretEnvelopeV2 {
  return sealWith(settingsSecretKeyRing(keyBase64), plaintext, location);
}

function sealWith(
  ring: EncryptionKeyRing,
  plaintext: string,
  location: SecretValueLocation,
): SecretEnvelopeV2 {
  const sealed = ring.encrypt(plaintext, secretValueAad(location));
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
  stored: SecretEnvelope,
  location: SecretValueLocation,
): string {
  return ring.decrypt({
    keyId: stored.kid ?? null,
    iv: Buffer.from(stored.iv, 'base64'),
    ct: Buffer.from(stored.ct, 'base64'),
    tag: Buffer.from(stored.tag, 'base64'),
    ...(stored.v === 2 ? { aad: secretValueAad(location) } : {}),
  });
}

/**
 * Resolve a stored secret value to its plaintext. Plain strings are legacy
 * pre-encryption values and pass through unchanged; envelopes require a key
 * that opens them and an intact auth tag, and a `v: 2` envelope opens only at
 * the `location` it was written for. `previousKeys` are the keys of
 * `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`; an envelope naming a key id that
 * neither the current nor a previous key has throws `EncryptionKeyUnknown`.
 */
export function decryptSecretValue(
  stored: unknown,
  location: SecretValueLocation,
  keyBase64: string | undefined,
  previousKeys: string | readonly string[] = [],
): string {
  if (typeof stored === 'string') return stored;
  if (!isSecretEnvelope(stored)) {
    throw new Error('Stored secret value is neither a string nor a secret envelope.');
  }
  return openWith(settingsSecretKeyRing(keyBase64, previousKeys), stored, location);
}

/** The key id an envelope records, or `null` for anything else (including an envelope without one). */
export function secretValueKeyId(stored: unknown): string | null {
  return isSecretEnvelope(stored) ? (stored.kid ?? null) : null;
}

export type SecretValueReencryption =
  | { readonly verdict: 'reencrypted'; readonly value: SecretEnvelopeV2 }
  | { readonly verdict: 'already-current' | 'skipped' }
  | { readonly verdict: 'unreadable'; readonly reason: string };

/**
 * Judge one stored secret against the ring and, unless it is already in the
 * current format under the current key, produce its re-encryption bound to
 * `location`. A non-empty plain string is encrypted; an empty string, `null`
 * and any other shape are `skipped`. A `v: 1` envelope is re-encrypted even
 * under the current key, so it moves to the current format. A re-encryption
 * that does not open at `location` to the same plaintext is `unreadable`, so
 * the caller keeps the stored value.
 */
export function reencryptSecretValue(
  stored: unknown,
  location: SecretValueLocation,
  ring: EncryptionKeyRing,
): SecretValueReencryption {
  if (typeof stored === 'string') {
    return stored.length === 0 ? { verdict: 'skipped' } : sealChecked(ring, stored, location);
  }
  if (!isSecretEnvelope(stored)) return { verdict: 'skipped' };
  if (stored.v === 2 && ring.isCurrent(stored.kid)) return { verdict: 'already-current' };
  let plaintext: string;
  try {
    plaintext = openWith(ring, stored, location);
  } catch (err) {
    return { verdict: 'unreadable', reason: unreadableReason(err, stored.kid) };
  }
  return sealChecked(ring, plaintext, location);
}

/** Seal for `location`, and hand the value out only if it opens there again to the same plaintext. */
function sealChecked(
  ring: EncryptionKeyRing,
  plaintext: string,
  location: SecretValueLocation,
): SecretValueReencryption {
  const value = sealWith(ring, plaintext, location);
  let readBack: string | null;
  try {
    readBack = openWith(ring, value, location);
  } catch {
    readBack = null;
  }
  if (readBack !== plaintext) {
    return {
      verdict: 'unreadable',
      reason: `its re-encryption under the key with id "${value.kid}" does not read back`,
    };
  }
  return { verdict: 'reencrypted', value };
}

/** A secret counts as "set" when it is an envelope or a non-empty legacy string. */
export function secretValueIsSet(stored: unknown): boolean {
  if (isSecretEnvelope(stored)) return true;
  return typeof stored === 'string' && stored.length > 0;
}
