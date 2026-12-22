import type { RfqEvent } from '../api/rfq';

/** The customer's decision on an offer, by the status change the platform writes with it. */
const DECISION_OF: Readonly<Record<string, string>> = {
  approved: 'customer-accepted-revision',
  canceled: 'customer-rejected-revision',
};

/**
 * The history as the customer reads it: one entry for one decision. Accepting or rejecting an
 * offer writes two events at once, the decision and the status change it makes; the admin's
 * history merges the pair (`quote_requests`' `history-projection.ts`) and so does this one,
 * keeping the decision. Two events written in one call may tie on their time and come in either
 * order, so both neighbours are looked at. A sales rep's own approval or cancellation stays.
 */
export function quoteRequestHistory(events: readonly RfqEvent[]): RfqEvent[] {
  return events.filter((event, index) => {
    const decision = DECISION_OF[event.eventType];
    if (decision === undefined) return true;
    return ![events[index - 1], events[index + 1]].some(
      (other) => other?.eventType === decision && other.actorCustomerAccountId === event.actorCustomerAccountId,
    );
  });
}
