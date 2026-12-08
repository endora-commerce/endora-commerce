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
 * ## Key id
 *
 * The stored ciphertext starts with `v2:<key id>:` (12 ASCII bytes), naming the
 * key it was written under — the first 8 hex characters of the key's SHA-256.
 * The reader accepts the current key and every key in
 * `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS`, so the key can be changed without
 * making enrolled second factors unusable; `mfa reencrypt-secrets` then moves
 * every row onto the current key. A row written before key ids has no prefix
 * and is tried under the current key, then each previous one. The prefix lives
 * in the ciphertext column rather than a column of its own so that no
 * migration is needed and a row stays one self-describing value.
 */
const VARIABLE = 'MFA_SECRET_ENCRYPTION_KEY';
const HEADER_LENGTH = 12;
const HEADER_RE = /^v2:([0-9a-f]{8}):$/;

export interface EncryptedSecret {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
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

function split(secret: EncryptedSecret): { keyId: string | null; ct: Buffer } {
  if (secret.ciphertext.length >= HEADER_LENGTH) {
    const match = HEADER_RE.exec(secret.ciphertext.subarray(0, HEADER_LENGTH).toString('latin1'));
    if (match) return { keyId: match[1]!, ct: secret.ciphertext.subarray(HEADER_LENGTH) };
  }
  return { keyId: null, ct: secret.ciphertext };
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

  /** Encrypt a plaintext secret (the base32 TOTP secret) under the current key. */
  encrypt(plaintext: string): EncryptedSecret {
    const sealed = this.ring.encrypt(plaintext);
    return {
      ciphertext: Buffer.concat([Buffer.from(`v2:${sealed.keyId}:`, 'latin1'), sealed.ct]),
      iv: sealed.iv,
      authTag: sealed.tag,
    };
  }

  /**
   * Decrypt; throws if the ciphertext or tag has been tampered with, and
   * `EncryptionKeyUnknown` (naming the id) for a key that is not configured.
   */
  decrypt(secret: EncryptedSecret): string {
    const { keyId, ct } = split(secret);
    return this.ring.decrypt({ keyId, iv: secret.iv, ct, tag: secret.authTag });
  }

  /** The key id a stored secret records, or `null` for one written before key ids. */
  keyIdOf(secret: EncryptedSecret): string | null {
    return split(secret).keyId;
  }

  /** Whether a stored secret is already under the current key. */
  isCurrent(secret: EncryptedSecret): boolean {
    return this.ring.isCurrent(this.keyIdOf(secret));
  }
}

/** Timing-safe equality for two same-length hex/base64 strings. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
