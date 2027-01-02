import { describe, expect, it } from 'vitest';
import {
  decodeReturnsAttempt,
  encodeReturnsAttempt,
  postedUploadOf,
  type ReturnsAttempt,
} from '../../lib/returns/returnForm';

/**
 * The attempt cookie keeps the names of the files already accepted (issue #4010). Ten long names must
 * not take the whole budget: the names are shortened first, the answers are dropped only after that, and
 * the submission key always survives. A name is cut by characters, never inside one.
 */

const KEY = '9b2d3c4e-5f60-4718-8a9b-0c1d2e3f4a5b';
/** The cookie value's budget in bytes (`RETURNS_ATTEMPT_BUDGET`). */
const BUDGET = 3600;

const uploadId = (i: number): string => `7c3d0e22-${String(i).padStart(4, '0')}-4222-8222-222222222222`;
const repeatTo = (unit: string, codePoints: number): string => {
  const units = [...unit];
  return Array.from({ length: codePoints }, (_, i) => units[i % units.length]).join('');
};

function attemptWith(name: string): ReturnsAttempt {
  return {
    answers: {
      'contact.name': 'Anna Kowalska',
      'contact.email': 'anna@example.com',
      'lines.0.modelName': 'Drill X200',
      'lines.0.quantity': '1',
    },
    errors: ['generic'],
    uploads: Array.from({ length: 10 }, (_, i) => ({ uploadId: uploadId(i), filename: name, type: 'other' as const })),
    form: '/returns/new',
    submissionKey: KEY,
  };
}

/** No lone surrogate: a string that survives a UTF-8 round trip unchanged was not cut inside a character. */
const wholeCharacters = (s: string): boolean => Buffer.from(s, 'utf8').toString('utf8') === s;

describe('encodeReturnsAttempt — long kept file names', () => {
  it.each([
    ['plain ASCII', repeatTo('abcdefghij', 255)],
    ['Polish', repeatTo('żółćęśąźń', 255)],
    ['characters outside the BMP', repeatTo('📎🧾', 255)],
  ])('keeps ten %s names of 255 characters within the budget, with the answers and the key', (_label, name) => {
    const attempt = attemptWith(name);
    const value = encodeReturnsAttempt(attempt);
    expect(Buffer.byteLength(value, 'utf8')).toBeLessThanOrEqual(BUDGET);

    const decoded = decodeReturnsAttempt(value)!;
    expect(decoded.submissionKey).toBe(KEY);
    expect(decoded.answers).toEqual(attempt.answers);
    expect(decoded.uploads.map((u) => u.uploadId)).toEqual(attempt.uploads.map((u) => u.uploadId));
    for (const upload of decoded.uploads) {
      expect(wholeCharacters(upload.filename)).toBe(true);
      expect(name.startsWith(upload.filename)).toBe(true);
      expect([...upload.filename].length).toBeLessThan(255);
    }
  });

  it('leaves the names whole while the attempt fits', () => {
    const attempt = attemptWith('receipt.pdf');
    expect(decodeReturnsAttempt(encodeReturnsAttempt(attempt))).toEqual(attempt);
  });
});

describe('postedUploadOf — the posted name limit', () => {
  it('cuts a posted name by characters, never inside one', () => {
    const name = repeatTo('📎', 300);
    const form = new FormData();
    form.set(`uploadName.${uploadId(1)}`, name);
    const { filename } = postedUploadOf(form, uploadId(1));
    expect(wholeCharacters(filename)).toBe(true);
    expect([...filename].length).toBe(255);
  });
});
