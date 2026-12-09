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
 * This is a verbatim duplication of the codec that used to live at
 * `settings/services/secret-value-codec.ts`. The original justification —
 * importing the settings module's private codec across a module boundary would
 * couple the two modules (Principle I) and break independent removability — no
 * longer holds: feature 072 T018 moved that codec into the kernel
 * (`kernel/settings/secret-value-codec.ts`), and a module may import the kernel.
 * The duplication is therefore now debt, not a trade; it is left in place here
 * because collapsing it is a behaviour-carrying change, not part of the
 * relocation. Both codecs read the SAME
 * env key `SETTINGS_SECRET_ENCRYPTION_KEY` (base64, 32 bytes) — no new secret to
 * provision — and produce self-describing envelopes, so a value written by one
 * decrypts under the other.
 *
 * Key id: an envelope written today carries `kid`, the id of the key it was
 * written under, and the reader accepts the current key plus every key in
 * `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS` — the kernel's `EncryptionKeyRing`,
 * so this copy and the settings codec cannot disagree about either.
 * `credentials reencrypt-secrets` moves every stored field onto the current key.
 *
 * There is NO plaintext fallback on write: encrypting without a key throws
 * {@link SecretKeyMissing} (fail-closed, the desired behaviour for credentials).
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
  return sealWith(credentialsSecretKeyRing(keyBase64), plaintext);
}

/**
 * Resolve a stored secret value to its plaintext. Plain strings are legacy
 * pre-encryption values and pass through unchanged; envelopes require a key
 * that opens them and an intact auth tag. `previousKeys` are the keys of
 * `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`; an envelope naming a key id no
 * configured key has throws `EncryptionKeyUnknown`.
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
  return openWith(credentialsSecretKeyRing(keyBase64, previousKeys), stored);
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
 * Judge one stored field value against the ring and, unless it is already
 * under the current key, produce its re-encryption. Only envelopes are
 * considered: a plain string in a field cannot be told apart from a non-secret
 * field's value without the type registry, and is `skipped`.
 */
export function reencryptSecretValue(
  stored: unknown,
  ring: EncryptionKeyRing,
): SecretValueReencryption {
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
