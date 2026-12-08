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
 * Legacy tolerance: values stored as plain strings (pre-043 secrets such as
 * `search.llm.embedder_api_key`) are returned as-is on read and re-encrypted
 * on the next write. There is NO plaintext fallback on write — encrypting
 * without a key throws {@link SecretKeyMissing}.
 */

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32;
const VARIABLE = 'SETTINGS_SECRET_ENCRYPTION_KEY';

export interface SecretEnvelope {
  v: 1;
  alg: typeof ALGORITHM;
  /** Id of the key the value was written under; absent on envelopes written before key ids. */
  kid?: string;
  iv: string;
  ct: string;
  tag: string;
}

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

export function isSecretEnvelope(value: unknown): value is SecretEnvelope {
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

export function encryptSecretValue(
  plaintext: string,
  keyBase64: string | undefined,
): SecretEnvelope {
  return sealWith(settingsSecretKeyRing(keyBase64), plaintext);
}

function sealWith(ring: EncryptionKeyRing, plaintext: string): SecretEnvelope {
  const sealed = ring.encrypt(plaintext);
  return {
    v: 1,
    alg: ALGORITHM,
    kid: sealed.keyId,
    iv: sealed.iv.toString('base64'),
    ct: sealed.ct.toString('base64'),
    tag: sealed.tag.toString('base64'),
  };
}

function openWith(ring: EncryptionKeyRing, stored: SecretEnvelope): string {
  return ring.decrypt({
    keyId: stored.kid ?? null,
    iv: Buffer.from(stored.iv, 'base64'),
    ct: Buffer.from(stored.ct, 'base64'),
    tag: Buffer.from(stored.tag, 'base64'),
  });
}

/**
 * Resolve a stored secret value to its plaintext. Plain strings are legacy
 * pre-encryption values and pass through unchanged; envelopes require a key
 * that opens them and an intact auth tag. `previousKeys` are the keys of
 * `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`; an envelope naming a key id that
 * neither the current nor a previous key has throws `EncryptionKeyUnknown`.
 */
export function decryptSecretValue(
  stored: unknown,
  keyBase64: string | undefined,
  previousKeys: string | readonly string[] = [],
): string {
  if (typeof stored === 'string') return stored;
  if (!isSecretEnvelope(stored)) {
    throw new Error('Stored secret value is neither a string nor a v1 secret envelope.');
  }
  return openWith(settingsSecretKeyRing(keyBase64, previousKeys), stored);
}

/** The key id an envelope records, or `null` for anything else (including an envelope without one). */
export function secretValueKeyId(stored: unknown): string | null {
  return isSecretEnvelope(stored) ? (stored.kid ?? null) : null;
}

export type SecretValueReencryption =
  | { readonly verdict: 'reencrypted'; readonly value: SecretEnvelope }
  | { readonly verdict: 'already-current' | 'skipped' }
  | { readonly verdict: 'unreadable'; readonly reason: string };

/**
 * Judge one stored secret against the ring and, unless it is already under the
 * current key, produce its re-encryption. A non-empty plain string is
 * encrypted; an empty string, `null` and any other shape are `skipped`.
 */
export function reencryptSecretValue(
  stored: unknown,
  ring: EncryptionKeyRing,
): SecretValueReencryption {
  if (typeof stored === 'string') {
    return stored.length === 0
      ? { verdict: 'skipped' }
      : { verdict: 'reencrypted', value: sealWith(ring, stored) };
  }
  if (!isSecretEnvelope(stored)) return { verdict: 'skipped' };
  if (ring.isCurrent(stored.kid)) return { verdict: 'already-current' };
  let plaintext: string;
  try {
    plaintext = openWith(ring, stored);
  } catch (err) {
    return { verdict: 'unreadable', reason: unreadableReason(err, stored.kid) };
  }
  return { verdict: 'reencrypted', value: sealWith(ring, plaintext) };
}

/** A secret counts as "set" when it is an envelope or a non-empty legacy string. */
export function secretValueIsSet(stored: unknown): boolean {
  if (isSecretEnvelope(stored)) return true;
  return typeof stored === 'string' && stored.length > 0;
}
