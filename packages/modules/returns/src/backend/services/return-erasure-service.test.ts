import { describe, expect, it } from 'vitest';
import { ERASED_FIELDS, isAlreadyGone } from './return-erasure-service.js';
import { RETURN_CASE_AUDIT_KEYS } from './return-audit-state.js';

/**
 * `specs/180-off-platform-complaints/` FR-B43 — an erasure re-run after a rollback meets
 * objects whose bytes it already deleted; the stores say so in their own ways.
 */
describe('isAlreadyGone', () => {
  it('reads a missing object through the store’s wrapping error', () => {
    const enoent = Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
    expect(isAlreadyGone(Object.assign(new Error('cannot remove'), { cause: enoent }))).toBe(true);
    expect(isAlreadyGone({ cause: { code: 404 } })).toBe(true);
    expect(isAlreadyGone({ cause: { name: 'NoSuchKey' } })).toBe(true);
    expect(isAlreadyGone({ cause: { $metadata: { httpStatusCode: 404 } } })).toBe(true);
  });

  it('does not excuse any other failure', () => {
    expect(isAlreadyGone(new Error('timeout'))).toBe(false);
    expect(isAlreadyGone({ cause: { code: 'EACCES' } })).toBe(false);
    expect(isAlreadyGone({ cause: { statusCode: 503 } })).toBe(false);
    expect(isAlreadyGone(undefined)).toBe(false);
  });
});

/** Issue #905 (owner ruling of 2026-12-29) — the comment sent with a withdrawal is erased like the other free text. */
describe('what the erasure of an account names', () => {
  it('names the comment sent with a withdrawal', () => {
    expect(ERASED_FIELDS).toContain('withdrawalComment');
  });
});

/**
 * Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
 * until 30 days after payout) — the entry says how many cases kept one, never the number.
 */
describe('what the erasure of an account records of the numbers it kept', () => {
  it('records a count, which the audit allowlist takes', () => {
    expect(RETURN_CASE_AUDIT_KEYS.has('refundAccountsKept')).toBe(true);
  });
});
