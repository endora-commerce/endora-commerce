import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import {
  createPayer,
  partyChangeEvent,
  partyChangeRefusal,
  payerFreezeRefusal,
  payerFreezes,
  payerChangeable,
  payerRegime,
  type PartyChangeFacts,
  type PartyRow,
} from './party-rules.js';

/**
 * `specs/199-quote-request-parties/` T015 (data-model I-1 – I-6, research R-03, R-06) — what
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
  return {
    candidates: [ROOT, BRANCH],
    branchOnChannel: true,
    contactEligibility: 'eligible',
    storedContactInBranch: true,
    contactInBranch: true,
    ...overrides,
  };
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

/** T034 (data-model §4) — what the admin detail's `payerChangeable` says, matching the refusals. */
describe('payerChangeable (T034)', () => {
  it.each([
    ['an open draft', row(), 'open'],
    ['an open customer request', row({ status: 'Pending', sharedWithCustomer: true }), 'open'],
    ['an empty payer, in any status', row({ status: 'Approved', payerOrganizationId: null }), 'fill'],
    ['a fixed payer', row({ status: 'Pending', sharedWithCustomer: true, payerFixedAt: FIXED_AT }), 'none'],
    ['an open payer after the customer’s decision', row({ status: 'Approved' }), 'none'],
  ] as const)('%s → %s', (_why, input, expected) => {
    expect(payerChangeable(input)).toBe(expected);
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

describe('partyChangeRefusal — every contact eligibility (QA M2, FR-009a, R-06 rule 4)', () => {
  const UNAVAILABLE = (token: string) => ({ status: 409, code: ERROR_CODES.RFQ_SHARE_CUSTOMER_UNAVAILABLE, token });
  const tokens = ['not_member', 'inactive', 'blocked', 'no_rollup'] as const;

  it('a shared quote takes an eligible contact and refuses every other token', () => {
    const shared = row({ status: 'Pending', sharedWithCustomer: true });
    expect(partyChangeRefusal(shared, { customerAccountId: NEW_CONTACT }, facts())).toBeNull();
    for (const token of tokens) {
      expect(
        refusal(partyChangeRefusal(shared, { customerAccountId: NEW_CONTACT }, facts({ contactEligibility: token }))),
        token,
      ).toEqual(UNAVAILABLE(token));
    }
  });

  it('a draft takes an eligible contact and no_rollup only', () => {
    expect(partyChangeRefusal(row(), { customerAccountId: NEW_CONTACT }, facts())).toBeNull();
    expect(partyChangeRefusal(row(), { customerAccountId: NEW_CONTACT }, facts({ contactEligibility: 'no_rollup' }))).toBeNull();
    for (const token of ['not_member', 'inactive', 'blocked'] as const) {
      expect(
        refusal(partyChangeRefusal(row(), { customerAccountId: NEW_CONTACT }, facts({ contactEligibility: token }))),
        token,
      ).toEqual(UNAVAILABLE(token));
    }
  });
});

describe('partyChangeRefusal — a branch move with a payer re-pick (QA M3, R-06 rule 2)', () => {
  it('is refused different_customer when the stored payer is not a candidate of the new branch, whatever payer is named', () => {
    // Intended: rule 2 judges the branch against the *stored* payer before rule 3 looks at the
    // named one, so a branch whose candidates leave out the stored payer is a different
    // customer (FR-008, FR-009) — re-picking the payer in the same body does not get around it.
    expect(
      refusal(
        partyChangeRefusal(
          row(),
          { organizationId: OTHER_BRANCH, payerOrganizationId: LINKED },
          facts({ candidates: [LINKED, OTHER_BRANCH] }),
        ),
      ),
    ).toEqual({ status: 422, code: ERROR_CODES.RFQ_PAYER_NOT_CANDIDATE, token: 'different_customer' });
  });

  it('is accepted when the stored payer stays a candidate and the stale-only re-pick rule holds', () => {
    // The stored payer is still a candidate of the new branch, so a draft may not re-pick it.
    expect(
      refusal(
        partyChangeRefusal(row(), { organizationId: OTHER_BRANCH, payerOrganizationId: LINKED }, facts({ candidates: [LINKED, ROOT, OTHER_BRANCH] })),
      ),
    ).toEqual(STORED_PAYER_VALID);
    expect(partyChangeRefusal(row(), { organizationId: OTHER_BRANCH }, facts({ candidates: [ROOT, OTHER_BRANCH] }))).toBeNull();
  });
});

describe('createPayer (research R-07; FR-001, FR-012, FR-016)', () => {
  const resolved = (preset: string | null, ids: string[] = [ROOT, BRANCH]) => ({
    candidates: ids.map((organizationId) => ({ organizationId })),
    preset,
  });

  it('stores a named candidate, and refuses a named non-candidate', () => {
    expect(createPayer(BRANCH, resolved(ROOT), { allowEmpty: false })).toEqual({ payerOrganizationId: BRANCH });
    const refused = createPayer(STRANGER, resolved(ROOT), { allowEmpty: true });
    expect('refusal' in refused && refusal(refused.refusal)).toEqual(NOT_CANDIDATE);
  });

  it('takes the preset when none is named', () => {
    expect(createPayer(undefined, resolved(ROOT), { allowEmpty: false })).toEqual({ payerOrganizationId: ROOT });
  });

  it('several links, none named: the route refuses RFQ_PAYER_REQUIRED, the other paths store none', () => {
    const refused = createPayer(undefined, resolved(null, [LINKED, STRANGER, ROOT, BRANCH]), { allowEmpty: false });
    expect('refusal' in refused && refusal(refused.refusal)).toEqual({ status: 422, code: ERROR_CODES.RFQ_PAYER_REQUIRED, token: undefined });
    expect(createPayer(undefined, resolved(null), { allowEmpty: true })).toEqual({ payerOrganizationId: null });
  });
});

describe('payerFreezeRefusal and payerFreezes (research R-03; FR-011, FR-012, R3-R4)', () => {
  it('refuses an empty payer and a stale one; a candidate may be frozen', () => {
    expect(refusal(payerFreezeRefusal(null, [ROOT, BRANCH]))).toEqual({ status: 422, code: ERROR_CODES.RFQ_PAYER_REQUIRED, token: undefined });
    expect(refusal(payerFreezeRefusal(LINKED, [ROOT, BRANCH]))).toEqual({ status: 422, code: ERROR_CODES.RFQ_PAYER_NOT_CANDIDATE, token: 'stale' });
    expect(payerFreezeRefusal(ROOT, [ROOT, BRANCH])).toBeNull();
  });

  it('the first response freezes only a shared quote whose payer is not fixed yet', () => {
    expect(payerFreezes(row({ sharedWithCustomer: true }))).toBe(true);
    expect(payerFreezes(row({ sharedWithCustomer: true, payerFixedAt: FIXED_AT }))).toBe(false);
    expect(payerFreezes(row({ sharedWithCustomer: false }))).toBe(false);
  });
});

describe('partyChangeRefusal — an Approved quote’s head-office contact hands over (owner decision P7 = A)', () => {
  const approved = row({ status: 'Approved', sharedWithCustomer: true, payerFixedAt: FIXED_AT });
  const STATUS = { status: 409, code: ERROR_CODES.RFQ_PARTY_CHANGE_NOT_ALLOWED, token: 'status' };

  it('a head-office contact outside the branch may move to an eligible branch member', () => {
    expect(
      partyChangeRefusal(approved, { customerAccountId: NEW_CONTACT }, facts({ storedContactInBranch: false, contactInBranch: true })),
    ).toBeNull();
    expect(partyChangeEvent(approved, { customerAccountId: NEW_CONTACT })).toBe('parties-changed');
  });

  it('refuses a branch member changed to another on an Approved quote', () => {
    expect(refusal(partyChangeRefusal(approved, { customerAccountId: NEW_CONTACT }, facts()))).toEqual(STATUS);
  });

  it('refuses a head-office contact changed to another head-office account', () => {
    expect(
      refusal(
        partyChangeRefusal(approved, { customerAccountId: NEW_CONTACT }, facts({ storedContactInBranch: false, contactInBranch: false })),
      ),
    ).toEqual(STATUS);
  });

  it('refuses a branch member who is not eligible, and any payer or branch change with it', () => {
    const handOver = facts({ storedContactInBranch: false, contactInBranch: true });
    expect(
      refusal(partyChangeRefusal(approved, { customerAccountId: NEW_CONTACT }, { ...handOver, contactEligibility: 'blocked' })),
    ).toEqual(STATUS);
    expect(refusal(partyChangeRefusal(approved, { customerAccountId: NEW_CONTACT, payerOrganizationId: BRANCH }, handOver))).toEqual(STATUS);
    expect(refusal(partyChangeRefusal(approved, { customerAccountId: NEW_CONTACT, organizationId: OTHER_BRANCH }, handOver))).toEqual(
      STATUS,
    );
  });

  it('refuses the hand-over on a Canceled or Expired quote', () => {
    for (const status of ['Canceled', 'Expired'] as const) {
      expect(
        refusal(
          partyChangeRefusal(
            row({ status, sharedWithCustomer: true }),
            { customerAccountId: NEW_CONTACT },
            facts({ storedContactInBranch: false, contactInBranch: true }),
          ),
        ),
        status,
      ).toEqual(STATUS);
    }
  });
});
