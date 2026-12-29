import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ConsentProofAddressCodec } from './consent-proof-address-codec.js';

const OLD = randomBytes(32).toString('base64');
const NEW = randomBytes(32).toString('base64');
const ID = randomUUID();
const ADDRESS = 'ada@example.com';
const codec = (key: string, previous: string[] = []) => ConsentProofAddressCodec.from(key, previous)!;

describe('the address of a consent proof, encrypted', () => {
  it('opens for its own proof, and shows nothing of the address as stored', () => {
    const stored = codec(NEW).seal(ADDRESS, ID);
    expect(JSON.stringify(stored)).not.toContain('ada');
    expect(stored).toMatchObject({ v: 2, alg: 'aes-256-gcm', kid: codec(NEW).keyId });
    expect(codec(NEW).open(stored, ID)).toBe(ADDRESS);
  });

  it('is different each time, so two proofs of one customer cannot be matched by their ciphertext', () => {
    expect(codec(NEW).seal(ADDRESS, ID).ct).not.toBe(codec(NEW).seal(ADDRESS, ID).ct);
  });

  it('does not open for another proof, with another key, or when it is no envelope', () => {
    const stored = codec(NEW).seal(ADDRESS, ID);
    expect(codec(NEW).open(stored, randomUUID())).toBeNull();
    expect(codec(OLD).open(stored, ID)).toBeNull();
    for (const other of [null, {}, ADDRESS, { ...stored, kid: undefined }]) expect(codec(NEW).open(other, ID)).toBeNull();
  });

  it('without a key there is no codec, and a key that cannot be used refuses', () => {
    expect(ConsentProofAddressCodec.from(undefined, [])).toBeNull();
    expect(ConsentProofAddressCodec.from('', [])).toBeNull();
    expect(() => ConsentProofAddressCodec.from('too-short', [])).toThrow(/SETTINGS_SECRET_ENCRYPTION_KEY/);
  });

  describe('after the key is changed', () => {
    const stored = codec(OLD).seal(ADDRESS, ID);

    it('opens under the previous key, and is re-encrypted once', () => {
      const current = codec(NEW, [OLD]);
      expect(current.open(stored, ID)).toBe(ADDRESS);
      const result = current.reencrypt(stored, ID);
      if (result.verdict !== 'reencrypted') throw new Error(result.verdict);
      expect(codec(NEW).open(result.value, ID)).toBe(ADDRESS);
      expect(current.reencrypt(result.value, ID)).toEqual({ verdict: 'already-current' });
    });

    it('reports an address no key opens, one of another proof and one that is no envelope; and skips a proof without one', () => {
      expect(codec(NEW).reencrypt(stored, ID)).toMatchObject({ verdict: 'unreadable' });
      expect(codec(NEW, [OLD]).reencrypt(stored, randomUUID())).toMatchObject({ verdict: 'unreadable' });
      expect(codec(NEW).reencrypt({ v: 1 }, ID)).toMatchObject({ verdict: 'unreadable' });
      expect(codec(NEW).reencrypt(null, ID)).toEqual({ verdict: 'skipped' });
    });
  });
});
