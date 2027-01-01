import { describe, expect, it } from 'vitest';
import { consentProofDeleteAfter, consentProofKeeping } from './consent-proof-retention.js';

/** Issue #3020, owner's decision A: six years from the end of the year the consent ended or was last used in. */
describe('consentProofDeleteAfter', () => {
  const at = (endedAt: string, lastEmailAt: string | null = null) =>
    consentProofDeleteAfter(new Date(endedAt), lastEmailAt === null ? null : new Date(lastEmailAt), 6).toISOString();

  it.each([
    ['any day of the year', '2026-03-05T12:00:00Z', '2033-01-01T12:00:00.000Z'],
    ['the last moment that is 2026 everywhere', '2026-12-31T09:59:59.999Z', '2033-01-01T12:00:00.000Z'],
    ['the first moment that is 2027 somewhere', '2026-12-31T10:00:00Z', '2034-01-01T12:00:00.000Z'],
    ['the first moment of the year by UTC', '2027-01-01T00:00:00Z', '2034-01-01T12:00:00.000Z'],
  ])('%s', (_name, endedAt, expected) => {
    expect(at(endedAt)).toBe(expected);
  });

  it('a later e-mail decides, and an earlier one does not', () => {
    expect(at('2026-03-05T12:00:00Z', '2027-02-01T00:00:00Z')).toBe('2034-01-01T12:00:00.000Z');
    expect(at('2027-02-01T00:00:00Z', '2026-03-05T12:00:00Z')).toBe('2034-01-01T12:00:00.000Z');
  });

  it('no time zone sees a proof deleted before the end of its sixth year', () => {
    const westernmost = -12 * 3_600_000;
    const deleteAfter = Date.parse(at('2026-12-31T09:59:59.999Z'));
    expect(new Date(deleteAfter + westernmost).getUTCFullYear()).toBe(2033);
  });
});

describe('the period of the shop (#3938)', () => {
  it('dates a proof by the years it is given', () => {
    expect(consentProofDeleteAfter(new Date('2026-03-05T12:00:00Z'), null, 1).toISOString()).toBe('2028-01-01T12:00:00.000Z');
  });

  it('is what the account page and the delete dialog name, and nothing is said while it cannot be read', async () => {
    expect(await consentProofKeeping(() => null, async () => 3)).toEqual({ years: 3, addressKept: false });
    expect(await consentProofKeeping(() => null, () => Promise.reject(new Error('unreadable')))).toBeNull();
  });
});
