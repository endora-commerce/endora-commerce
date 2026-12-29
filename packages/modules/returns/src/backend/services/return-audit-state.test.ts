/**
 * The allowlists of `return-audit-state.ts` (issue #470, D-288;
 * `specs/conventions/audit-state.md` §6). What each audited write records is
 * held to them by `backend/test/integration/returns/audit-state-sentinels.test.ts`,
 * against the database; this file holds the lists themselves: no field that
 * carries a case's value is on the case list, and the union is exactly the two.
 */
import { describe, expect, it } from 'vitest';
import { RETURN_CASE_AUDIT_KEYS, RETURNS_AUDIT_KEYS, RETURNS_CONFIGURATION_AUDIT_KEYS } from './return-audit-state.js';

/** The value-carrying fields of a return case and its rows, as their entities name them. */
const CASE_VALUE_FIELDS = [
  // The tenant anchor.
  'organizationId',
  'customerAccountId',
  // Money.
  'appliedReturnCost',
  'returnCost',
  'totalRefundAmount',
  'approvedRefundAmount',
  'defaultRefundAmount',
  'approvedDeliveryRefund',
  'approvedSurchargeRefund',
  'amount',
  'quantity',
  // Free text and personal data.
  'contact',
  'returnAddress',
  'resolutionNote',
  'alternativeConsentNote',
  'withdrawalReceivedNote',
  'withdrawalMarkReason',
  'receivedOn',
  'reimbursementExcludedReason',
  'note',
  'reason',
  'body',
  'filename',
  'externalReference',
  'purchaseProofNumber',
  'serialNumber',
  'description',
  'productName',
  'email',
  'phone',
  'name',
];

describe('returns audit-log keys (#470)', () => {
  it('lists no field that carries a case’s value on the case list', () => {
    expect(CASE_VALUE_FIELDS.filter((key) => RETURN_CASE_AUDIT_KEYS.has(key))).toEqual([]);
  });

  it('is the union of the case list and the configuration list', () => {
    expect([...RETURNS_AUDIT_KEYS].sort()).toEqual([...new Set([...RETURN_CASE_AUDIT_KEYS, ...RETURNS_CONFIGURATION_AUDIT_KEYS])].sort());
  });
});
