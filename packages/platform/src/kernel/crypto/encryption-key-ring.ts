import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * A current AES-256-GCM key plus the previous keys a reader still accepts, so
 * an operator can change an encryption key without making the values stored
 * under the old one unreadable.
 *
 * ## The key id
 *
 * Every value written through a ring records the **key id** of the key it was
 * written under: the first 8 hex characters of the SHA-256 of the raw 32-byte
 * key. It is derived rather than configured, so there is no second variable to
 * keep in step with the key, and two deployments holding the same key agree on
 * its id. Eight hex characters are a label, not a secret and not a uniqueness
 * guarantee across the world — they only have to tell apart the handful of keys
 * one deployment holds at a time, and a collision there is refused at
 * construction.
 *
 * ## Current and previous keys
 *
 * The writer always uses the current key. The reader picks the key by id; a
 * value with **no** key id (written before ids existed) is tried under the
 * current key, then under each previous key in order, and the GCM auth tag
 * decides which one opened it. An id that matches no configured key is an
 * {@link EncryptionKeyUnknown} naming the id — never an attempt under a guess.
 *
 * Previous keys come from `<VARIABLE>_PREVIOUS`, comma-separated, each one the
 * same base64 32-byte form as the current key.
 *
 * ## Additional authenticated data
 *
 * `encrypt` and `decrypt` take optional additional authenticated data: bytes
 * that are not stored in the ciphertext but must be supplied again to open it.
 * A codec passes the place a value is stored, so a value copied to another
 * place does not open there. A value opened with different data fails exactly
 * as a damaged one does. What the bytes mean, and whether a value carries any,
 * is the codec's; the ring only threads them through.
 *
 * The GCM tag is always 16 bytes: the ring writes 16 and refuses any other
 * length on read.
 *
 * It reads no environment and holds no state beyond the keys it was given, so
 * each codec that stores ciphertext builds one from whatever its composition
 * already reads.
 */

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
/**
 * The GCM tag is 16 bytes, stated on both sides: a decipher told the length refuses a shorter
 * tag instead of checking only its first bytes. 16 is the cipher's default, so every value
 * written before this was stated already carries a 16-byte tag.
 */
const TAG_LENGTH = 16;
const KEY_LENGTH = 32;
const KEY_ID_LENGTH = 8;

/** The shape a key id has: 8 lowercase hex characters. */
export const ENCRYPTION_KEY_ID_RE = /^[0-9a-f]{8}$/;

/** The raw output of one AES-256-GCM encryption. */
export interface AesGcmCiphertext {
  readonly iv: Buffer;
  readonly ct: Buffer;
  readonly tag: Buffer;
}

/** A ciphertext plus the id of the key it was written under. */
export interface KeyedCiphertext extends AesGcmCiphertext {
  readonly keyId: string;
}

/** The id of a raw 32-byte key: the first 8 hex characters of its SHA-256. */
export function encryptionKeyId(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, KEY_ID_LENGTH);
}

/** Split a comma-separated key list, trimming each entry and dropping blanks. */
export function parseEncryptionKeyList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/** A configured key does not decode to 32 bytes. */
export class EncryptionKeyInvalid extends Error {
  override readonly name = 'EncryptionKeyInvalid';
  readonly code = 'ENCRYPTION_KEY_INVALID' as const;
  constructor(
    readonly variable: string,
    readonly actualBytes: number,
  ) {
    super(
      `${variable} is misconfigured — ${variable.endsWith('_PREVIOUS') ? 'every key in it' : 'it'} ` +
        `must decode to ${KEY_LENGTH} bytes ` +
        `(got ${actualBytes}). Generate one with \`openssl rand -base64 32\`.`,
    );
  }
}

/** A stored value names a key id that no configured key has. */
export class EncryptionKeyUnknown extends Error {
  override readonly name = 'EncryptionKeyUnknown';
  readonly code = 'ENCRYPTION_KEY_UNKNOWN' as const;
  constructor(
    readonly keyId: string,
    readonly variable: string,
  ) {
    super(
      `A stored value was encrypted under key id "${keyId}", which is neither ${variable} ` +
        `nor any key in ${variable}_PREVIOUS. Add the key whose id is "${keyId}" to ` +
        `${variable}_PREVIOUS and restart.`,
    );
  }
}

/**
 * Why a stored value could not be decrypted, in words for an operator: the key
 * id it names is not configured, or no configured key verifies it.
 */
export function unreadableReason(err: unknown, keyId: string | null | undefined): string {
  if (err instanceof EncryptionKeyUnknown) {
    return `written under key id "${err.keyId}", which is not configured`;
  }
  if (keyId) return `does not decrypt under the key with id "${keyId}"`;
  return 'records no key id and no configured key decrypts it';
}

interface RingKey {
  readonly id: string;
  readonly key: Buffer;
}

function decodeKey(base64: string, variable: string): RingKey {
  const key = Buffer.from(base64, 'base64');
  if (key.length !== KEY_LENGTH) throw new EncryptionKeyInvalid(variable, key.length);
  return { id: encryptionKeyId(key), key };
}

function open(key: Buffer, sealed: AesGcmCiphertext, aad: Buffer | undefined): string {
  const decipher = createDecipheriv(ALGORITHM, key, sealed.iv, { authTagLength: TAG_LENGTH });
  decipher.setAuthTag(sealed.tag);
  if (aad) decipher.setAAD(aad);
  return Buffer.concat([decipher.update(sealed.ct), decipher.final()]).toString('utf8');
}

export interface EncryptionKeyRingInput {
  /** The environment variable the current key comes from; names it in every error. */
  readonly variable: string;
  /** The current key, base64 of 32 bytes. */
  readonly current: string;
  /** Previous keys: a list, or the raw comma-separated `<variable>_PREVIOUS` value. */
  readonly previous?: string | readonly string[] | undefined;
}

export class EncryptionKeyRing {
  readonly currentKeyId: string;

  private constructor(
    readonly variable: string,
    private readonly current: RingKey,
    private readonly previous: readonly RingKey[],
  ) {
    this.currentKeyId = current.id;
  }

  static create(input: EncryptionKeyRingInput): EncryptionKeyRing {
    const current = decodeKey(input.current, input.variable);
    const raw =
      typeof input.previous === 'string'
        ? parseEncryptionKeyList(input.previous)
        : [...(input.previous ?? [])];
    const previous: RingKey[] = [];
    const seen = new Map<string, Buffer>([[current.id, current.key]]);
    for (const entry of raw) {
      const key = decodeKey(entry, `${input.variable}_PREVIOUS`);
      const known = seen.get(key.id);
      if (known) {
        // The same key listed twice (or the current key left in the previous
        // list) is harmless. Two different keys sharing an id is not: the
        // reader could not tell which one a value names.
        if (!known.equals(key.key)) {
          throw new Error(
            `${input.variable} and ${input.variable}_PREVIOUS hold two different keys with the ` +
              `same key id "${key.id}". Generate a new key.`,
          );
        }
        continue;
      }
      seen.set(key.id, key.key);
      previous.push(key);
    }
    return new EncryptionKeyRing(input.variable, current, previous);
  }

  /** Whether a stored key id is the current key's. A missing id is never current. */
  isCurrent(keyId: string | null | undefined): boolean {
    return keyId === this.currentKeyId;
  }

  /** Whether any configured key has this id. */
  hasKey(keyId: string): boolean {
    return keyId === this.current.id || this.previous.some((k) => k.id === keyId);
  }

  /** Encrypt under the current key, binding the optional additional authenticated data. */
  encrypt(plaintext: string, aad?: Buffer): KeyedCiphertext {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, this.current.key, iv, { authTagLength: TAG_LENGTH });
    if (aad) cipher.setAAD(aad);
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return { keyId: this.current.id, iv, ct, tag: cipher.getAuthTag() };
  }

  /**
   * Decrypt a stored value. With a key id, under exactly that key or an
   * {@link EncryptionKeyUnknown}; without one, under the current key and then
   * each previous key, throwing the current key's failure if none opens it.
   * A value sealed with additional authenticated data opens only with the same
   * `aad`.
   */
  decrypt(
    sealed: AesGcmCiphertext & {
      readonly keyId?: string | null | undefined;
      readonly aad?: Buffer | undefined;
    },
  ): string {
    if (sealed.keyId) {
      const key =
        sealed.keyId === this.current.id
          ? this.current
          : this.previous.find((k) => k.id === sealed.keyId);
      if (!key) throw new EncryptionKeyUnknown(sealed.keyId, this.variable);
      return open(key.key, sealed, sealed.aad);
    }
    let firstFailure: unknown;
    for (const key of [this.current, ...this.previous]) {
      try {
        return open(key.key, sealed, sealed.aad);
      } catch (err) {
        firstFailure ??= err;
      }
    }
    throw firstFailure;
  }
}
