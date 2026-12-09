import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  EncryptionKeyInvalid,
  EncryptionKeyRing,
  EncryptionKeyUnknown,
  encryptionKeyId,
  parseEncryptionKeyList,
} from './encryption-key-ring.js';
import {
  formatReencryptionReport,
  parseReencryptionArgs,
  reencryptInBatches,
  type ReencryptionVerdict,
} from './reencryption.js';

const OLD_KEY = randomBytes(32).toString('base64');
const NEW_KEY = randomBytes(32).toString('base64');
const VARIABLE = 'EXAMPLE_ENCRYPTION_KEY';

/** A ciphertext as a pre-key-id writer produced it: no key id anywhere. */
function legacyCiphertext(plaintext: string, keyBase64: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyBase64, 'base64'), iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { iv, ct, tag: cipher.getAuthTag() };
}

describe('encryption key id', () => {
  it('is the first 8 hex characters of the SHA-256 of the raw key', () => {
    const raw = Buffer.from(NEW_KEY, 'base64');
    const expected = createHash('sha256').update(raw).digest('hex').slice(0, 8);
    expect(encryptionKeyId(raw)).toBe(expected);
    expect(encryptionKeyId(raw)).toMatch(/^[0-9a-f]{8}$/);
  });

  it('is the same for the same key and differs between keys', () => {
    const a = EncryptionKeyRing.create({ variable: VARIABLE, current: NEW_KEY });
    const b = EncryptionKeyRing.create({ variable: VARIABLE, current: NEW_KEY });
    const c = EncryptionKeyRing.create({ variable: VARIABLE, current: OLD_KEY });
    expect(a.currentKeyId).toBe(b.currentKeyId);
    expect(a.currentKeyId).not.toBe(c.currentKeyId);
  });
});

describe('parseEncryptionKeyList', () => {
  it('splits on commas and drops blanks', () => {
    expect(parseEncryptionKeyList(` ${OLD_KEY} ,, ${NEW_KEY} `)).toEqual([OLD_KEY, NEW_KEY]);
    expect(parseEncryptionKeyList('')).toEqual([]);
    expect(parseEncryptionKeyList(undefined)).toEqual([]);
  });
});

describe('EncryptionKeyRing', () => {
  it('writes under the current key and the ciphertext carries its key id', () => {
    const ring = EncryptionKeyRing.create({ variable: VARIABLE, current: NEW_KEY, previous: [OLD_KEY] });
    const sealed = ring.encrypt('payload');
    expect(sealed.keyId).toBe(ring.currentKeyId);
    expect(ring.decrypt(sealed)).toBe('payload');
  });

  it('the reader accepts a value written under a previous key', () => {
    const before = EncryptionKeyRing.create({ variable: VARIABLE, current: OLD_KEY });
    const sealed = before.encrypt('payload');
    const after = EncryptionKeyRing.create({ variable: VARIABLE, current: NEW_KEY, previous: [OLD_KEY] });
    expect(after.decrypt(sealed)).toBe('payload');
    expect(after.isCurrent(sealed.keyId)).toBe(false);
  });

  it('reads a value with no key id under the current key, then under each previous key', () => {
    const ring = EncryptionKeyRing.create({ variable: VARIABLE, current: NEW_KEY, previous: [OLD_KEY] });
    expect(ring.decrypt(legacyCiphertext('under-new', NEW_KEY))).toBe('under-new');
    expect(ring.decrypt(legacyCiphertext('under-old', OLD_KEY))).toBe('under-old');
  });

  it('throws when no configured key opens a value with no key id', () => {
    const ring = EncryptionKeyRing.create({ variable: VARIABLE, current: NEW_KEY });
    expect(() => ring.decrypt(legacyCiphertext('under-old', OLD_KEY))).toThrow();
  });

  it('names the key id when a value was written under a key that is not configured', () => {
    const before = EncryptionKeyRing.create({ variable: VARIABLE, current: OLD_KEY });
    const sealed = before.encrypt('payload');
    const after = EncryptionKeyRing.create({ variable: VARIABLE, current: NEW_KEY });
    expect(() => after.decrypt(sealed)).toThrow(EncryptionKeyUnknown);
    try {
      after.decrypt(sealed);
    } catch (err) {
      expect((err as EncryptionKeyUnknown).keyId).toBe(before.currentKeyId);
      expect((err as Error).message).toContain(before.currentKeyId);
      expect((err as Error).message).toContain(`${VARIABLE}_PREVIOUS`);
    }
  });

  it('refuses a previous key of the wrong length, naming the previous-key variable', () => {
    const short = randomBytes(16).toString('base64');
    expect(() =>
      EncryptionKeyRing.create({ variable: VARIABLE, current: NEW_KEY, previous: [short] }),
    ).toThrow(EncryptionKeyInvalid);
    expect(() =>
      EncryptionKeyRing.create({ variable: VARIABLE, current: NEW_KEY, previous: [short] }),
    ).toThrow(`${VARIABLE}_PREVIOUS`);
  });

  it('refuses a current key of the wrong length, naming the variable', () => {
    const short = randomBytes(16).toString('base64');
    expect(() => EncryptionKeyRing.create({ variable: VARIABLE, current: short })).toThrow(
      EncryptionKeyInvalid,
    );
  });

  it('accepts the previous-key list as the comma-separated environment value', () => {
    const before = EncryptionKeyRing.create({ variable: VARIABLE, current: OLD_KEY });
    const sealed = before.encrypt('payload');
    const after = EncryptionKeyRing.create({
      variable: VARIABLE,
      current: NEW_KEY,
      previous: `${randomBytes(32).toString('base64')},${OLD_KEY}`,
    });
    expect(after.decrypt(sealed)).toBe('payload');
  });
});

/** The message a call throws, so two failures can be compared. */
function failureOf(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('expected the call to throw');
}

describe('EncryptionKeyRing — additional authenticated data', () => {
  const A = Buffer.from('settings:a.api_key:global_value');
  const B = Buffer.from('settings:b.api_key:global_value');

  it('a value sealed with additional data opens with the same data', () => {
    const ring = EncryptionKeyRing.create({ variable: VARIABLE, current: NEW_KEY });
    const sealed = ring.encrypt('payload', A);
    expect(ring.decrypt({ ...sealed, aad: Buffer.from(A) })).toBe('payload');
  });

  it('refuses other additional data with the same message as a damaged tag', () => {
    const ring = EncryptionKeyRing.create({ variable: VARIABLE, current: NEW_KEY });
    const sealed = ring.encrypt('payload', A);
    const flipped = Buffer.from(sealed.tag);
    flipped[0] = flipped[0]! ^ 0x01;
    const wrongPlace = failureOf(() => ring.decrypt({ ...sealed, aad: B }));
    const damaged = failureOf(() => ring.decrypt({ ...sealed, tag: flipped, aad: A }));
    expect(wrongPlace).toBe(damaged);
  });

  it('refuses a value sealed with additional data when opened without it, and the reverse', () => {
    const ring = EncryptionKeyRing.create({ variable: VARIABLE, current: NEW_KEY });
    const bound = ring.encrypt('payload', A);
    expect(() =>
      ring.decrypt({ keyId: bound.keyId, iv: bound.iv, ct: bound.ct, tag: bound.tag }),
    ).toThrow();
    const unbound = ring.encrypt('payload');
    expect(() => ring.decrypt({ ...unbound, aad: A })).toThrow();
  });

  it('refuses a shortened tag even when its bytes are the true prefix', () => {
    const ring = EncryptionKeyRing.create({ variable: VARIABLE, current: NEW_KEY });
    const sealed = ring.encrypt('payload');
    expect(sealed.tag).toHaveLength(16);
    expect(() => ring.decrypt({ ...sealed, tag: sealed.tag.subarray(0, 12) })).toThrow();
    expect(() =>
      ring.decrypt({ iv: sealed.iv, ct: sealed.ct, tag: sealed.tag.subarray(0, 12) }),
    ).toThrow();
  });

  it('still reads a value with no key id written under a previous key', () => {
    const ring = EncryptionKeyRing.create({
      variable: VARIABLE,
      current: NEW_KEY,
      previous: [OLD_KEY],
    });
    expect(ring.decrypt(legacyCiphertext('under-old', OLD_KEY))).toBe('under-old');
  });
});

describe('reencryptInBatches', () => {
  interface Row {
    id: string;
    state: 'stale' | 'current' | 'unreadable';
  }

  function rows(): Row[] {
    return [
      { id: 'a', state: 'stale' },
      { id: 'b', state: 'current' },
      { id: 'c', state: 'stale' },
      { id: 'd', state: 'unreadable' },
      { id: 'e', state: 'stale' },
    ];
  }

  async function run(table: Row[], dryRun: boolean, batchSize = 2) {
    const commits: string[][] = [];
    const counts = await reencryptInBatches<Row>({
      batchSize,
      dryRun,
      loadBatch: async (afterId, limit) =>
        table.filter((r) => afterId === null || r.id > afterId).slice(0, limit),
      reencrypt: (row, apply): ReencryptionVerdict => {
        if (row.state === 'unreadable') return 'unreadable';
        if (row.state === 'current') return 'already-current';
        if (apply) row.state = 'current';
        return 'reencrypted';
      },
      commitBatch: async (batch) => {
        commits.push(batch.map((r) => r.id));
      },
    });
    return { counts, commits };
  }

  it('re-encrypts every stale value in batches and reports the counts', async () => {
    const table = rows();
    const { counts, commits } = await run(table, false);
    expect(counts).toEqual({ reencrypted: 3, alreadyCurrent: 1, unreadable: 1 });
    expect(commits).toEqual([['a', 'b'], ['c', 'd'], ['e']]);
    expect(table.filter((r) => r.state === 'stale')).toEqual([]);
  });

  it('is idempotent: a second run finds everything current', async () => {
    const table = rows();
    await run(table, false);
    const { counts } = await run(table, false);
    expect(counts).toEqual({ reencrypted: 0, alreadyCurrent: 4, unreadable: 1 });
  });

  it('a dry run counts the same values and writes nothing', async () => {
    const table = rows();
    const { counts, commits } = await run(table, true);
    expect(counts).toEqual({ reencrypted: 3, alreadyCurrent: 1, unreadable: 1 });
    expect(commits).toEqual([]);
    expect(table.filter((r) => r.state === 'stale')).toHaveLength(3);
  });
});

describe('parseReencryptionArgs', () => {
  it('reads --dry-run and --batch-size', () => {
    expect(parseReencryptionArgs([])).toEqual({ dryRun: false, batchSize: 500 });
    expect(parseReencryptionArgs(['--dry-run', '--batch-size=50'])).toEqual({
      dryRun: true,
      batchSize: 50,
    });
  });

  it('refuses an unknown flag and a batch size that is not a positive integer', () => {
    expect(parseReencryptionArgs(['--force'])).toEqual({ error: expect.stringContaining('--force') });
    expect(parseReencryptionArgs(['--batch-size=0'])).toEqual({
      error: expect.stringContaining('--batch-size'),
    });
  });
});

describe('formatReencryptionReport', () => {
  it('prints the three counts and says when nothing was written', () => {
    const lines = formatReencryptionReport({
      subject: 'secret settings',
      keyId: 'abcd1234',
      dryRun: true,
      counts: { reencrypted: 3, alreadyCurrent: 2, unreadable: 1 },
      unreadable: ['setting c.api_key (value v3): no key'],
    });
    const text = lines.join('\n');
    expect(text).toContain('abcd1234');
    expect(text).toMatch(/re-encrypted:\s+3/);
    expect(text).toMatch(/already current:\s+2/);
    expect(text).toMatch(/unreadable:\s+1/);
    expect(text).toContain('setting c.api_key (value v3): no key');
    expect(text).toContain('Dry run');
  });
});
