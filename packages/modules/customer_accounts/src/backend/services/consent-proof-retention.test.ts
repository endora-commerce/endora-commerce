import { describe, expect, it } from 'vitest';
import { COMMUNICATION_CONSENT_PROOF_RETENTION_YEARS } from '@endora-commerce/contracts';
import { consentProofDeleteAfter, consentProofRetentionYears } from './consent-proof-retention.js';

/** Issue #3020, owner's decision A: six years from the end of the year the consent ended or was last used in. */
describe('consentProofDeleteAfter', () => {
  const at = (endedAt: string, lastEmailAt: string | null = null) =>
    consentProofDeleteAfter(new Date(endedAt), lastEmailAt === null ? null : new Date(lastEmailAt)).toISOString();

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

/** Issue #3755 — the period the account page and the delete dialog name is the one the dates are counted with. */
describe('consentProofRetentionYears', () => {
  it('is the contract’s period, and the one a deletion date is counted with', () => {
    expect(consentProofRetentionYears()).toBe(COMMUNICATION_CONSENT_PROOF_RETENTION_YEARS);
    const deleteAfter = consentProofDeleteAfter(new Date('2026-03-05T12:00:00Z'), null);
    expect(deleteAfter.getUTCFullYear()).toBe(2026 + consentProofRetentionYears() + 1);
  });
});
