import { timingSafeEqual } from 'crypto';
import {
  EncryptionKeyInvalid,
  EncryptionKeyRing,
  parseEncryptionKeyList,
} from '@endora-commerce/platform/kernel';

/**
 * Authenticated encryption for the TOTP secret at rest (feature 042, R7).
 *
 * AES-256-GCM via Node's built-in crypto — no new dependency. The 32-byte key
 * comes from `MFA_SECRET_ENCRYPTION_KEY` (base64). Each enrolment row stores
 * its own random 12-byte IV and the GCM auth tag, so a copy of the database
 * does not yield working TOTP secrets.
 *
 * ## Key id and enrolment binding
 *
 * The stored ciphertext starts with `v3:<key id>:` (12 ASCII bytes), naming the
 * key it was written under — the first 8 hex characters of the key's SHA-256.
 * A `v3` secret is bound to its enrolment: the AES-GCM additional
 * authenticated data is `mfa_enrolments:<enrolment id>:secret_ciphertext`, so a
 * secret copied into another enrolment row does not open there and fails as a
 * damaged one does. A row written before 0.115.0 (`v2:<key id>:`, or no
 * prefix) is bound to nothing and keeps reading; `mfa reencrypt-secrets`
 * moves it to `v3`.
 *
 * The reader accepts the current key and every key in
 * `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS`, so the key can be changed without
 * making enrolled second factors unusable; `mfa reencrypt-secrets` then moves
 * every row onto the current key and format. A row written before key ids has
 * no prefix and is tried under the current key, then each previous one. The prefix lives
 * in the ciphertext column rather than a column of its own so that no
 * migration is needed and a row stays one self-describing value.
 */
const VARIABLE = 'MFA_SECRET_ENCRYPTION_KEY';
const HEADER_LENGTH = 12;
const HEADER_RE = /^v([23]):([0-9a-f]{8}):$/;
const CURRENT_VERSION = 3;

export interface EncryptedSecret {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
}

/** The enrolment a secret is stored for, which a `v3` secret is bound to. */
export interface MfaSecretLocation {
  readonly enrolmentId: string;
}

function mfaSecretAad(location: MfaSecretLocation): Buffer {
  const id = location.enrolmentId;
  if (id.length === 0 || id.includes(':')) {
    throw new Error(`An enrolment id must be non-empty and hold no ':' (got "${id}").`);
  }
  return Buffer.from(`mfa_enrolments:${id}:secret_ciphertext`, 'utf8');
}

/** The current and previous keys as the environment holds them. */
export interface MfaKeys {
  readonly current: string | undefined;
  readonly previous: readonly string[];
}

export function mfaKeysFromEnvironment(env: NodeJS.ProcessEnv = process.env): MfaKeys {
  return {
    current: env['MFA_SECRET_ENCRYPTION_KEY'] || undefined,
    previous: parseEncryptionKeyList(env['MFA_SECRET_ENCRYPTION_KEY_PREVIOUS']),
  };
}

function split(secret: EncryptedSecret): {
  version: 1 | 2 | 3;
  keyId: string | null;
  ct: Buffer;
} {
  if (secret.ciphertext.length >= HEADER_LENGTH) {
    const match = HEADER_RE.exec(secret.ciphertext.subarray(0, HEADER_LENGTH).toString('latin1'));
    if (match) {
      return {
        version: match[1] === '3' ? 3 : 2,
        keyId: match[2]!,
        ct: secret.ciphertext.subarray(HEADER_LENGTH),
      };
    }
  }
  return { version: 1, keyId: null, ct: secret.ciphertext };
}

export class SecretCipher {
  private readonly ring: EncryptionKeyRing;

  constructor(keyBase64: string, previousKeysBase64: readonly string[] = []) {
    try {
      this.ring = EncryptionKeyRing.create({
        variable: VARIABLE,
        current: keyBase64,
        previous: previousKeysBase64,
      });
    } catch (err) {
      // The boot failure an operator meets for a malformed current key keeps
      // its wording; a malformed previous key names its own variable.
      if (err instanceof EncryptionKeyInvalid && err.variable === VARIABLE) {
        throw new Error(`${VARIABLE} must decode to 32 bytes (got ${err.actualBytes}).`);
      }
      throw err;
    }
  }

  /** The id of the key every new secret is written under. */
  get currentKeyId(): string {
    return this.ring.currentKeyId;
  }

  /**
   * Encrypt a plaintext secret (the base32 TOTP secret) under the current key,
   * bound to the enrolment it is stored for.
   */
  encrypt(plaintext: string, location: MfaSecretLocation): EncryptedSecret {
    const sealed = this.ring.encrypt(plaintext, mfaSecretAad(location));
    return {
      ciphertext: Buffer.concat([
        Buffer.from(`v${CURRENT_VERSION}:${sealed.keyId}:`, 'latin1'),
        sealed.ct,
      ]),
      iv: sealed.iv,
      authTag: sealed.tag,
    };
  }

  /**
   * Decrypt; throws if the ciphertext or tag has been altered or a `v3` secret
   * is read for another enrolment, and `EncryptionKeyUnknown` (naming the id)
   * for a key that is not configured.
   */
  decrypt(secret: EncryptedSecret, location: MfaSecretLocation): string {
    const { version, keyId, ct } = split(secret);
    return this.ring.decrypt({
      keyId,
      iv: secret.iv,
      ct,
      tag: secret.authTag,
      ...(version === CURRENT_VERSION ? { aad: mfaSecretAad(location) } : {}),
    });
  }

  /** The key id a stored secret records, or `null` for one written before key ids. */
  keyIdOf(secret: EncryptedSecret): string | null {
    return split(secret).keyId;
  }

  /** Whether a stored secret is already in the current format under the current key. */
  isCurrent(secret: EncryptedSecret): boolean {
    const { version, keyId } = split(secret);
    return version === CURRENT_VERSION && this.ring.isCurrent(keyId);
  }
}

/** Timing-safe equality for two same-length hex/base64 strings. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
