import { describe, expect, it } from 'vitest';
import { rfqListStatus } from '../../../../packages/modules/quote_requests/src/admin/lib/list-status';

/**
 * The quote request list shows one status per row. `Created from admin` names who made the quote,
 * which the Origin column now says, so an open quote is named by where it stands instead: not
 * shared yet, or awaiting the customer, or pending the operator's answer. A closed quote keeps its
 * stored status whatever the two flags say.
 */
describe('rfqListStatus — the one status the list shows', () => {
  it.each([
    // status, sharedWithCustomer, awaitingCustomerRevisionAcceptance, expected
    ['Created from admin', false, true, { kind: 'unshared' }],
    ['Created from admin', true, true, { kind: 'awaitingCustomer' }],
    ['Created from admin', undefined, true, { kind: 'awaitingCustomer' }],
    // Never written by a command today; the status still means the customer has the next move.
    ['Created from admin', true, false, { kind: 'awaitingCustomer' }],
    ['Pending', true, true, { kind: 'awaitingCustomer' }],
    ['Pending', true, false, { kind: 'status', status: 'Pending' }],
    ['Pending', undefined, false, { kind: 'status', status: 'Pending' }],
    // An operator can cancel a draft nobody was shown: closed wins over not shared.
    ['Canceled', false, false, { kind: 'status', status: 'Canceled' }],
    ['Approved', true, true, { kind: 'status', status: 'Approved' }],
    ['Completed', true, false, { kind: 'status', status: 'Completed' }],
    ['Expired', true, true, { kind: 'status', status: 'Expired' }],
    ['Superseded', false, false, { kind: 'status', status: 'Superseded' }],
  ] as const)('%s, shared %s, awaiting customer %s → %o', (status, sharedWithCustomer, awaiting, expected) => {
    expect(
      rfqListStatus({
        status,
        awaitingCustomerRevisionAcceptance: awaiting,
        ...(sharedWithCustomer !== undefined ? { sharedWithCustomer } : {}),
      }),
    ).toEqual(expected);
  });
});
