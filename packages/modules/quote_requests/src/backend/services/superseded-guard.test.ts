import { describe, expect, it } from 'vitest';
import { assertNotSuperseded } from './superseded-guard.js';
import { lockUnchangedRow } from './transition-lock.js';

/**
 * `specs/213-quote-base-document/` T022 (FR-054, research R-07) — the one guard, and its second
 * asking under the row lock: a quote superseded between a path's read and its lock is refused for
 * that reason, not as a concurrent update.
 */
describe('assertNotSuperseded', () => {
  it('refuses a Superseded quote with 409 RFQ_SUPERSEDED, naming no quote', () => {
    expect(() => assertNotSuperseded({ status: 'Superseded' })).toThrow(
      expect.objectContaining({ statusCode: 409, code: 'RFQ_SUPERSEDED', message: 'This quote was replaced by a newer one.' }),
    );
  });

  it.each(['Pending', 'Created from admin', 'Approved', 'Canceled', 'Expired', 'Completed'] as const)('lets %s through', (status) => {
    expect(() => assertNotSuperseded({ status })).not.toThrow();
  });
});

describe('lockUnchangedRow({ refuseSuperseded })', () => {
  const em = (row: { version: number; status: string } | null) =>
    ({ execute: async () => (row ? [row] : []) }) as never;
  const read = { id: '00000000-0000-4000-8000-000000000001', version: 3 };

  it('answers RFQ_SUPERSEDED for a row superseded since the read, before comparing the version', async () => {
    await expect(lockUnchangedRow(em({ version: 4, status: 'Superseded' }), read, { refuseSuperseded: true })).rejects.toMatchObject({
      statusCode: 409,
      code: 'RFQ_SUPERSEDED',
    });
  });

  it('without the option, the same row is a concurrent update', async () => {
    await expect(lockUnchangedRow(em({ version: 4, status: 'Superseded' }), read)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });

  it('an open, unchanged row passes; a changed one is still VERSION_CONFLICT', async () => {
    await expect(lockUnchangedRow(em({ version: 3, status: 'Pending' }), read, { refuseSuperseded: true })).resolves.toBeUndefined();
    await expect(lockUnchangedRow(em({ version: 5, status: 'Pending' }), read, { refuseSuperseded: true })).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    });
  });
});
