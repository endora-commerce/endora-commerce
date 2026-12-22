import { describe, expect, it } from 'vitest';
import type { RfqEvent } from '../../lib/api/rfq';
import { quoteRequestHistory } from '../../lib/quote-requests/history';

/**
 * One decision of the customer on an offer writes two events at once, the decision and the
 * status change it makes; the customer's history shows the decision alone. Events written in one
 * call may tie on their time and come back in either order.
 */

const CUSTOMER = 'acc-1';
const event = (id: string, eventType: string, actorCustomerAccountId: string | null): RfqEvent => ({
  id,
  eventType,
  actorCustomerAccountId,
  actorRoleLabel: null,
  payload: {},
  revisionId: null,
  createdAt: '2026-10-02T10:00:00.000Z',
});

const CASES: readonly { name: string; events: RfqEvent[]; shown: string[] }[] = [
  {
    name: 'an acceptance shows the decision, not the approval it makes',
    events: [event('d', 'customer-accepted-revision', CUSTOMER), event('s', 'approved', CUSTOMER)],
    shown: ['d'],
  },
  {
    name: 'a rejection shows the decision, whichever of the two comes first',
    events: [event('s', 'canceled', CUSTOMER), event('d', 'customer-rejected-revision', CUSTOMER)],
    shown: ['d'],
  },
  {
    name: "a sales rep's approval beside the customer's acceptance stays",
    events: [event('d', 'customer-accepted-revision', CUSTOMER), event('s', 'approved', null)],
    shown: ['d', 's'],
  },
  {
    name: "a sales rep's cancellation beside the customer's rejection stays",
    events: [event('d', 'customer-rejected-revision', CUSTOMER), event('s', 'canceled', null)],
    shown: ['d', 's'],
  },
  {
    name: 'an approval beside a decision of the other kind stays',
    events: [event('d', 'customer-rejected-revision', CUSTOMER), event('s', 'approved', CUSTOMER)],
    shown: ['d', 's'],
  },
  {
    name: 'an approval with no decision beside it stays',
    events: [event('n', 'note-added', null), event('s', 'approved', CUSTOMER), event('m', 'modified', null)],
    shown: ['n', 's', 'm'],
  },
];

describe('quoteRequestHistory — one entry for one customer decision', () => {
  it.each(CASES)('$name', ({ events, shown }) => {
    expect(quoteRequestHistory(events).map((e) => e.id)).toEqual(shown);
  });
});
