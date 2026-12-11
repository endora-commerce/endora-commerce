import {
  ENCRYPTION_KEY_ID_RE,
  EncryptionKeyInvalid,
  EncryptionKeyRing,
  unreadableReason,
} from '@endora-commerce/platform/kernel';

/**
 * Secret-value codec for credential-configuration secret fields (feature 058,
 * research §R4).
 *
 * The cipher is the kernel's `EncryptionKeyRing` (AES-256-GCM, key ids,
 * previous keys); what this file owns is the stored envelope and the location a
 * value is bound to, both of which are this module's — the same split the
 * settings codec (`kernel/settings/secret-value-codec.ts`) and the MFA cipher
 * make. It reads the settings codec's key, `SETTINGS_SECRET_ENCRYPTION_KEY`
 * (base64, 32 bytes), so there is no second secret to provision, and writes the
 * same envelope shape.
 *
 * Key id: an envelope carries `kid`, the id of the key it was written under, and
 * the reader accepts the current key plus every key in
 * `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`.
 *
 * Location: an envelope written today (`v: 2`) is bound to the place it is
 * stored — the AES-GCM additional authenticated data is the
 * {@link CredentialSecretLocation}, the configuration's id and the field's key —
 * so a value copied into another configuration or another field does not open
 * there, and fails exactly as a damaged value does. `v: 2` always records `kid`.
 * An envelope written before 0.115.0 (`v: 1`, with or without `kid`) is bound to
 * nothing and keeps reading wherever it is; nothing writes `v: 1` any more, and
 * `credentials reencrypt-secrets` moves those values to `v: 2`. A secret saved
 * again through the module's own forms is sealed afresh for the row it is saved
 * in, so no flow of this module carries a ciphertext from one row to another.
 *
 * There is NO plaintext fallback on write: encrypting without a key throws
 * {@link SecretKeyMissing} (fail-closed, the desired behaviour for credentials).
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

/** An envelope bound to the {@link CredentialSecretLocation} it was written for. */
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
 * Where a secret field value is stored: the `values` column of one
 * `credential_configurations` row, under one field key. The row is named by its
 * id, which is fixed for the life of the row; a configuration deleted and
 * created again under the same code is a new row.
 */
export interface CredentialSecretLocation {
  readonly configurationId: string;
  readonly field: string;
}

export class SecretKeyMissing extends Error {
  override readonly name = 'SecretKeyMissing';
  readonly code = 'SETTING_SECRET_KEY_MISSING' as const;
  constructor() {
    super(
      'SETTINGS_SECRET_ENCRYPTION_KEY is not configured — secret credential fields cannot be processed.',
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

/** The ring for the current key and the previous ones, with this codec's own errors. */
export function credentialsSecretKeyRing(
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

/**
 * The additional authenticated data of a location:
 * `credential_configurations:<id>:values:<field>`. The id may hold no `:`; the
 * field key comes last, so whatever it holds the bytes name one location only.
 */
function secretValueAad(location: CredentialSecretLocation): Buffer {
  const { configurationId, field } = location;
  if (configurationId.length === 0 || configurationId.includes(':')) {
    throw new Error(
      `A credential configuration id must be non-empty and hold no ':' (got "${configurationId}").`,
    );
  }
  if (field.length === 0) throw new Error('A credential field key must be non-empty.');
  return Buffer.from(`credential_configurations:${configurationId}:values:${field}`, 'utf8');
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
export function isSecretEnvelope(value: unknown): value is SecretEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  const kid = v['kid'];
  const kidValid = typeof kid === 'string' && ENCRYPTION_KEY_ID_RE.test(kid);
  if (v['v'] === 1) return (kid === undefined || kidValid) && hasEnvelopeFields(v);
  if (v['v'] === 2) return kidValid && hasEnvelopeFields(v);
  return false;
}

function sealWith(
  ring: EncryptionKeyRing,
  plaintext: string,
  location: CredentialSecretLocation,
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
  location: CredentialSecretLocation,
): string {
  return ring.decrypt({
    keyId: stored.kid ?? null,
    iv: Buffer.from(stored.iv, 'base64'),
    ct: Buffer.from(stored.ct, 'base64'),
    tag: Buffer.from(stored.tag, 'base64'),
    ...(stored.v === 2 ? { aad: secretValueAad(location) } : {}),
  });
}

/** Encrypt a plaintext for the location it is about to be stored at. */
export function encryptSecretValue(
  plaintext: string,
  location: CredentialSecretLocation,
  keyBase64: string | undefined,
): SecretEnvelopeV2 {
  return sealWith(credentialsSecretKeyRing(keyBase64), plaintext, location);
}

/**
 * Resolve a stored secret value to its plaintext. Plain strings are legacy
 * pre-encryption values and pass through unchanged; envelopes require a key
 * that opens them and an intact auth tag, and a `v: 2` envelope opens only at
 * the `location` it was written for. `previousKeys` are the keys of
 * `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`; an envelope naming a key id no
 * configured key has throws `EncryptionKeyUnknown`.
 */
export function decryptSecretValue(
  stored: unknown,
  location: CredentialSecretLocation,
  keyBase64: string | undefined,
  previousKeys: string | readonly string[] = [],
): string {
  if (typeof stored === 'string') return stored;
  if (!isSecretEnvelope(stored)) {
    throw new Error('Stored secret value is neither a string nor a secret envelope.');
  }
  return openWith(credentialsSecretKeyRing(keyBase64, previousKeys), stored, location);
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
 * Judge one stored field value against the ring and, unless it is already in
 * the current format under the current key, produce its re-encryption bound to
 * `location`. Only envelopes are considered: a plain string in a field cannot be
 * told apart from a non-secret field's value without the type registry, and is
 * `skipped`. A `v: 1` envelope is re-encrypted even under the current key, so it
 * moves to the current format. A re-encryption that does not open at `location`
 * to the same plaintext is `unreadable`, so the caller keeps the stored value.
 */
export function reencryptSecretValue(
  stored: unknown,
  location: CredentialSecretLocation,
  ring: EncryptionKeyRing,
): SecretValueReencryption {
  if (!isSecretEnvelope(stored)) return { verdict: 'skipped' };
  if (stored.v === 2 && ring.isCurrent(stored.kid)) return { verdict: 'already-current' };
  // Checked before anything is sealed, so a value stored where nothing can be
  // bound is reported and the run carries on rather than stopping part-way.
  const unbindable = unbindableReason(location);
  if (unbindable) return { verdict: 'unreadable', reason: unbindable };
  let plaintext: string;
  try {
    plaintext = openWith(ring, stored, location);
  } catch (err) {
    return { verdict: 'unreadable', reason: unreadableReason(err, stored.kid) };
  }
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

/** Why a location cannot be bound, or `null` when it can. */
function unbindableReason(location: CredentialSecretLocation): string | null {
  try {
    secretValueAad(location);
    return null;
  } catch (err) {
    return `its location cannot be bound: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** A secret counts as "set" when it is an envelope or a non-empty legacy string. */
export function secretValueIsSet(stored: unknown): boolean {
  if (isSecretEnvelope(stored)) return true;
  return typeof stored === 'string' && stored.length > 0;
}
