import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import {
  partyChangeEvent,
  partyChangeRefusal,
  payerRegime,
  type PartyChangeFacts,
  type PartyRow,
} from './party-rules.js';

/**
 * `specs/194-quote-request-parties/` T015 (data-model I-1 – I-6, research R-03, R-06) — what
 * `quote_request.change_parties` may write, decided without a database. The Command reads the
 * facts (the candidates of the branch after the change, whether that branch is on the quote's
 * channel, the eligibility of the contact after the change) and asks here.
 */
const ROOT = '00000000-0000-4000-8000-0000000000a0';
const BRANCH = '00000000-0000-4000-8000-0000000000a2';
const OTHER_BRANCH = '00000000-0000-4000-8000-0000000000a3';
const LINKED = '00000000-0000-4000-8000-0000000000b1';
const STRANGER = '00000000-0000-4000-8000-0000000000c1';
const CONTACT = '00000000-0000-4000-8000-0000000000d1';
const NEW_CONTACT = '00000000-0000-4000-8000-0000000000d2';
const FIXED_AT = new Date('2026-11-30T10:00:00.000Z');

function row(overrides: Partial<PartyRow> = {}): PartyRow {
  return {
    status: 'Created from admin',
    sharedWithCustomer: false,
    organizationId: BRANCH,
    customerAccountId: CONTACT,
    payerOrganizationId: ROOT,
    payerFixedAt: null,
    ...overrides,
  };
}

function facts(overrides: Partial<PartyChangeFacts> = {}): PartyChangeFacts {
  return { candidates: [ROOT, BRANCH], branchOnChannel: true, contactEligibility: 'eligible', ...overrides };
}

function refusal(error: HttpError | null): { status: number; code: string; token: unknown } | null {
  if (error === null) return null;
  expect(error).toBeInstanceOf(HttpError);
  return { status: error.statusCode, code: error.code, token: (error.details as { code?: unknown } | undefined)?.code };
}

const PAYER_FIXED = { status: 409, code: ERROR_CODES.RFQ_PARTY_CHANGE_NOT_ALLOWED, token: 'payer_fixed' };
const STORED_PAYER_VALID = { status: 422, code: ERROR_CODES.RFQ_PAYER_NOT_CANDIDATE, token: 'stored_payer_valid' };
const NOT_CANDIDATE = { status: 422, code: ERROR_CODES.RFQ_PAYER_NOT_CANDIDATE, token: 'not_candidate' };

describe('payerRegime (research R-03)', () => {
  it('open, fixed, to be picked', () => {
    expect(payerRegime(row())).toBe('open');
    expect(payerRegime(row({ sharedWithCustomer: true, payerFixedAt: FIXED_AT }))).toBe('fixed');
    expect(payerRegime(row({ payerOrganizationId: null }))).toBe('to_be_picked');
    expect(payerRegime(row({ payerOrganizationId: null, payerFixedAt: FIXED_AT }))).toBe('to_be_picked');
  });
});

describe('partyChangeRefusal — the payer (FR-009, FR-011, FR-013)', () => {
  it('an unshared draft may change its payer only once the stored one is stale (FR-009 a)', () => {
    expect(refusal(partyChangeRefusal(row(), { payerOrganizationId: BRANCH }, facts()))).toEqual(STORED_PAYER_VALID);
    expect(
      partyChangeRefusal(row({ payerOrganizationId: LINKED }), { payerOrganizationId: BRANCH }, facts()),
    ).toBeNull();
  });

  it('an open shared request may take any current candidate (FR-011)', () => {
    const open = row({ status: 'Pending', sharedWithCustomer: true });
    expect(partyChangeRefusal(open, { payerOrganizationId: BRANCH }, facts())).toBeNull();
    expect(refusal(partyChangeRefusal(open, { payerOrganizationId: STRANGER }, facts()))).toEqual(NOT_CANDIDATE);
  });

  it('a fixed payer never changes (R3-R4)', () => {
    const fixed = row({ status: 'Pending', sharedWithCustomer: true, payerFixedAt: FIXED_AT });
    expect(refusal(partyChangeRefusal(fixed, { payerOrganizationId: BRANCH }, facts()))).toEqual(PAYER_FIXED);
  });

  it('an empty payer is filled once, from the candidates, in any status (FR-013)', () => {
    for (const status of ['Pending', 'Created from admin', 'Approved', 'Canceled', 'Expired', 'Completed'] as const) {
      const empty = row({ status, sharedWithCustomer: true, payerOrganizationId: null, payerFixedAt: FIXED_AT });
      expect(partyChangeRefusal(empty, { payerOrganizationId: LINKED }, facts({ candidates: [LINKED, ROOT, BRANCH] })))
        .toBeNull();
      expect(refusal(partyChangeRefusal(empty, { payerOrganizationId: STRANGER }, facts()))).toEqual(NOT_CANDIDATE);
    }
  });

  it('naming the stored payer again is no change', () => {
    const fixed = row({ status: 'Pending', sharedWithCustomer: true, payerFixedAt: FIXED_AT });
    expect(partyChangeRefusal(fixed, { payerOrganizationId: ROOT }, facts())).toBeNull();
  });
});

describe('partyChangeRefusal — the branch (FR-009, I-6)', () => {
  it('moves only while unshared, within the payer and on the channel', () => {
    expect(partyChangeRefusal(row(), { organizationId: OTHER_BRANCH }, facts({ candidates: [ROOT, OTHER_BRANCH] })))
      .toBeNull();
    expect(
      refusal(
        partyChangeRefusal(
          row({ status: 'Pending', sharedWithCustomer: true }),
          { organizationId: OTHER_BRANCH },
          facts({ candidates: [ROOT, OTHER_BRANCH] }),
        ),
      ),
    ).toEqual({ status: 409, code: ERROR_CODES.RFQ_PARTY_CHANGE_NOT_ALLOWED, token: 'shared' });
    expect(
      refusal(partyChangeRefusal(row(), { organizationId: OTHER_BRANCH }, facts({ candidates: [OTHER_BRANCH] }))),
    ).toEqual({ status: 422, code: ERROR_CODES.RFQ_PAYER_NOT_CANDIDATE, token: 'different_customer' });
    expect(
      refusal(
        partyChangeRefusal(
          row(),
          { organizationId: OTHER_BRANCH },
          facts({ candidates: [ROOT, OTHER_BRANCH], branchOnChannel: false }),
        ),
      ),
    ).toEqual({ status: 409, code: ERROR_CODES.RFQ_PARTY_CHANGE_NOT_ALLOWED, token: 'channel' });
  });

  it('keeps a contact valid for the new branch (R3-R3)', () => {
    expect(
      refusal(
        partyChangeRefusal(
          row(),
          { organizationId: OTHER_BRANCH },
          facts({ candidates: [ROOT, OTHER_BRANCH], contactEligibility: 'not_member' }),
        ),
      ),
    ).toEqual({ status: 409, code: ERROR_CODES.RFQ_SHARE_CUSTOMER_UNAVAILABLE, token: 'not_member' });
    expect(
      partyChangeRefusal(
        row(),
        { organizationId: OTHER_BRANCH, customerAccountId: NEW_CONTACT },
        facts({ candidates: [ROOT, OTHER_BRANCH] }),
      ),
    ).toBeNull();
  });
});

describe('partyChangeRefusal — the status and the contact (FR-009a, R-06)', () => {
  it('changes the contact only in Pending or Created from admin (US1-24: Approved is refused)', () => {
    for (const status of ['Pending', 'Created from admin'] as const) {
      expect(partyChangeRefusal(row({ status }), { customerAccountId: NEW_CONTACT }, facts())).toBeNull();
    }
    for (const status of ['Approved', 'Canceled', 'Expired', 'Completed'] as const) {
      expect(
        refusal(
          partyChangeRefusal(row({ status, sharedWithCustomer: true }), { customerAccountId: NEW_CONTACT }, facts()),
        ),
      ).toEqual({ status: 409, code: ERROR_CODES.RFQ_PARTY_CHANGE_NOT_ALLOWED, token: 'status' });
    }
  });

  it('a fill together with another change is held to the status rule', () => {
    expect(
      refusal(
        partyChangeRefusal(
          row({ status: 'Approved', sharedWithCustomer: true, payerOrganizationId: null }),
          { payerOrganizationId: ROOT, customerAccountId: NEW_CONTACT },
          facts(),
        ),
      ),
    ).toEqual({ status: 409, code: ERROR_CODES.RFQ_PARTY_CHANGE_NOT_ALLOWED, token: 'status' });
  });

  it('a draft takes any FR-004 account, a head office without roll-up too (FR-004b)', () => {
    expect(partyChangeRefusal(row(), { customerAccountId: NEW_CONTACT }, facts({ contactEligibility: 'no_rollup' })))
      .toBeNull();
    for (const reason of ['not_member', 'inactive', 'blocked'] as const) {
      expect(
        refusal(partyChangeRefusal(row(), { customerAccountId: NEW_CONTACT }, facts({ contactEligibility: reason }))),
      ).toEqual({ status: 409, code: ERROR_CODES.RFQ_SHARE_CUSTOMER_UNAVAILABLE, token: reason });
    }
  });

  it('a shared quote takes an eligible contact only', () => {
    const shared = row({ status: 'Pending', sharedWithCustomer: true, payerFixedAt: FIXED_AT });
    expect(partyChangeRefusal(shared, { customerAccountId: NEW_CONTACT }, facts())).toBeNull();
    for (const reason of ['no_rollup', 'not_member', 'inactive', 'blocked'] as const) {
      expect(
        refusal(partyChangeRefusal(shared, { customerAccountId: NEW_CONTACT }, facts({ contactEligibility: reason }))),
      ).toEqual({ status: 409, code: ERROR_CODES.RFQ_SHARE_CUSTOMER_UNAVAILABLE, token: reason });
    }
  });

  it('an unchanged contact on an unchanged branch is not re-judged', () => {
    expect(
      partyChangeRefusal(
        row({ payerOrganizationId: null }),
        { payerOrganizationId: ROOT },
        facts({ contactEligibility: 'blocked' }),
      ),
    ).toBeNull();
  });
});

describe('partyChangeEvent (data-model §2)', () => {
  it('a write that only fills an empty payer is parties-filled', () => {
    expect(partyChangeEvent(row({ payerOrganizationId: null }), { payerOrganizationId: ROOT })).toBe('parties-filled');
  });

  it('anything else that changes a party is one parties-changed', () => {
    expect(partyChangeEvent(row(), { customerAccountId: NEW_CONTACT })).toBe('parties-changed');
    expect(partyChangeEvent(row({ payerOrganizationId: LINKED }), { payerOrganizationId: ROOT })).toBe('parties-changed');
    expect(
      partyChangeEvent(row({ payerOrganizationId: null }), { payerOrganizationId: ROOT, customerAccountId: NEW_CONTACT }),
    ).toBe('parties-changed');
  });

  it('a body that names only what is stored changes nothing', () => {
    expect(partyChangeEvent(row(), { organizationId: BRANCH, payerOrganizationId: ROOT, customerAccountId: CONTACT })).toBeNull();
  });
});
