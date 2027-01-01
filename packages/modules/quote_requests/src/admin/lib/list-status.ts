import type { RfqStatus } from '@endora-commerce/contracts';

/** What the quote request list's Status column shows for one row: one status, never two badges. */
export type RfqListStatus =
  | { kind: 'unshared' }
  | { kind: 'awaitingCustomer' }
  | { kind: 'status'; status: RfqStatus };

/** What {@link rfqListStatus} reads of a list row. */
export interface RfqListStatusFacts {
  status: RfqStatus;
  awaitingCustomerRevisionAcceptance: boolean;
  /** `specs/192-quote-request-draft-share/` — absent on a reply that predates it, which is shared. */
  sharedWithCustomer?: boolean;
}

/**
 * The one status the list shows. `Created from admin` says who made the quote, which the Origin
 * column says now, so an open quote is named by where it stands: *Not shared* while the customer
 * cannot see it, *Awaiting customer* while the customer has the next move — every shared
 * `Created from admin` quote, whose customer must accept or reject it — and otherwise *Pending*.
 * A closed quote shows its stored status, whatever the two flags say.
 */
export function rfqListStatus(row: RfqListStatusFacts): RfqListStatus {
  if (row.status !== 'Created from admin' && row.status !== 'Pending') return { kind: 'status', status: row.status };
  if (row.sharedWithCustomer === false) return { kind: 'unshared' };
  if (row.status === 'Created from admin' || row.awaitingCustomerRevisionAcceptance) return { kind: 'awaitingCustomer' };
  return { kind: 'status', status: 'Pending' };
}
