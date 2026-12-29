import {
  ENCRYPTION_KEY_ID_RE,
  EncryptionKeyRing,
  unreadableReason,
} from '@endora-commerce/platform/kernel';

/**
 * The e-mail address of a consent's proof, encrypted (issue #3020). The key is
 * `SETTINGS_SECRET_ENCRYPTION_KEY`, the cipher the platform's `EncryptionKeyRing`, and the stored shape the
 * one the secret settings have. The address is bound to its row: copied to another it does not open.
 *
 * Encrypted, not hashed: a hash of an address can be guessed, and a keyed one is lost with its key.
 */

const VARIABLE = 'SETTINGS_SECRET_ENCRYPTION_KEY';
const ALGORITHM = 'aes-256-gcm';

export interface ConsentProofAddressEnvelope {
  readonly v: 2;
  readonly alg: typeof ALGORITHM;
  /** Id of the key the address was written under. */
  readonly kid: string;
  readonly iv: string;
  readonly ct: string;
  readonly tag: string;
}

export type ConsentProofAddressReencryption =
  | { readonly verdict: 'reencrypted'; readonly value: ConsentProofAddressEnvelope }
  | { readonly verdict: 'already-current' | 'skipped' }
  | { readonly verdict: 'unreadable'; readonly reason: string };

function boundTo(proofId: string): Buffer {
  return Buffer.from(`customer_communication_consent_proofs:${proofId}:address`, 'utf8');
}

function isEnvelope(value: unknown): value is ConsentProofAddressEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    v['v'] === 2 &&
    v['alg'] === ALGORITHM &&
    typeof v['kid'] === 'string' &&
    ENCRYPTION_KEY_ID_RE.test(v['kid']) &&
    typeof v['iv'] === 'string' &&
    typeof v['ct'] === 'string' &&
    typeof v['tag'] === 'string'
  );
}

/** Built once per use, so that a key that cannot be used refuses before anything is written. */
export class ConsentProofAddressCodec {
  private constructor(private readonly ring: EncryptionKeyRing) {}

  /**
   * `null` without a configured key: the proof is then kept without the address. A key that is set and cannot
   * be used throws instead, because losing the address over a typing error could not be put right.
   */
  static from(key: string | undefined, previousKeys: readonly string[]): ConsentProofAddressCodec | null {
    if (!key) return null;
    return new ConsentProofAddressCodec(
      EncryptionKeyRing.create({ variable: VARIABLE, current: key, previous: previousKeys }),
    );
  }

  get keyId(): string {
    return this.ring.currentKeyId;
  }

  seal(address: string, proofId: string): ConsentProofAddressEnvelope {
    const sealed = this.ring.encrypt(address, boundTo(proofId));
    return {
      v: 2,
      alg: ALGORITHM,
      kid: sealed.keyId,
      iv: sealed.iv.toString('base64'),
      ct: sealed.ct.toString('base64'),
      tag: sealed.tag.toString('base64'),
    };
  }

  /** The address, or `null` when no configured key opens it for this proof. */
  open(stored: unknown, proofId: string): string | null {
    if (!isEnvelope(stored)) return null;
    try {
      return this.decrypt(stored, proofId);
    } catch {
      return null;
    }
  }

  /** The address under the current key, handed out only if it reads back there. */
  reencrypt(stored: unknown, proofId: string): ConsentProofAddressReencryption {
    if (stored === null || stored === undefined) return { verdict: 'skipped' };
    if (!isEnvelope(stored)) return { verdict: 'unreadable', reason: 'it is not an encrypted address' };
    if (this.ring.isCurrent(stored.kid)) return { verdict: 'already-current' };
    let address: string;
    try {
      address = this.decrypt(stored, proofId);
    } catch (err) {
      return { verdict: 'unreadable', reason: unreadableReason(err, stored.kid) };
    }
    const value = this.seal(address, proofId);
    return this.open(value, proofId) === address
      ? { verdict: 'reencrypted', value }
      : { verdict: 'unreadable', reason: `its re-encryption under the key with id "${value.kid}" does not read back` };
  }

  private decrypt(stored: ConsentProofAddressEnvelope, proofId: string): string {
    return this.ring.decrypt({
      keyId: stored.kid,
      iv: Buffer.from(stored.iv, 'base64'),
      ct: Buffer.from(stored.ct, 'base64'),
      tag: Buffer.from(stored.tag, 'base64'),
      aad: boundTo(proofId),
    });
  }
}
