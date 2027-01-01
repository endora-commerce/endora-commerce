import { describe, expect, it } from 'vitest';
import {
  authorOfCurrentStatus,
  currentStatusAuthors,
  movedOnlyByPayment,
  type StatusTransitionRecord,
} from './status-authorship.js';

/**
 * Issue #284 — reading an order's transition history back to find out who put
 * it where it is.
 *
 * The three shapes research R14 tabulated are what an entry can carry, plus the
 * fourth it did not list:
 *
 * | `actorAdminUserId` | `impersonatedCustomerAccountId` | Means |
 * | --- | --- | --- |
 * | set | null | an administrator acted |
 * | set | set | an administrator acted on a customer's behalf |
 * | null | set | the customer acted themselves |
 * | **null** | **null** | **a `{ kind: 'system' }` actor acted** |
 *
 * The settlement ingress is the last row — and, since 0.113.0, any entry whose
 * `source` is `payment`, whoever the actor was. Since 0.113.0 a customer acting
 * for themselves is also on `actorCustomerAccountId`. Every other `source`
 * leaves the actor columns to decide, and the caller separates a shipment-held
 * order by the configured failure status — see `customer-cancellation.ts`.
 */

const AT = (ms: number): Date => new Date(1_700_000_000_000 + ms);

function entry(patch: Partial<StatusTransitionRecord> = {}): StatusTransitionRecord {
  return {
    orderId: 'order-1',
    actedAt: AT(0),
    statusAfter: 'on_hold',
    actorAdminUserId: null,
    impersonatedCustomerAccountId: null,
    ...patch,
  };
}

describe('authorOfCurrentStatus', () => {
  // `specs/186-aggregate-ports/` R-18.2 — the transition is a Command since
  // 0.113.0: a customer acting for themselves is on its own column, and the
  // settlement ingress names itself with `source: 'payment'`.
  it('reads the customer the bus records on its own column as a named actor', () => {
    expect(authorOfCurrentStatus([entry({ actorCustomerAccountId: 'buyer-1' })], 'on_hold')).toBe('named_actor');
  });

  it('reads the settlement ingress from its source, whoever its ambient actor was', () => {
    expect(authorOfCurrentStatus([entry({ actorAdminUserId: 'admin-7', source: 'payment' })], 'on_hold')).toBe(
      'system',
    );
    expect(authorOfCurrentStatus([entry({ actorAdminUserId: 'admin-7', source: 'shipment' })], 'on_hold')).toBe(
      'named_actor',
    );
  });

  // Issue #2672 — since 0.116.0 the ingress's code is the entry's own `callerSource`; an entry
  // recorded before it carries the code as `stateAfter.source`, which an
  // `order.status_transition` state has no field of its own to collide with.
  it('reads the settlement ingress from the entry’s callerSource, whoever its ambient actor was', () => {
    expect(authorOfCurrentStatus([entry({ actorAdminUserId: 'admin-7', callerSource: 'payment' })], 'on_hold')).toBe(
      'system',
    );
    expect(authorOfCurrentStatus([entry({ actorAdminUserId: 'admin-7', callerSource: 'shipment' })], 'on_hold')).toBe(
      'named_actor',
    );
  });

  it('prefers the entry’s callerSource to the after-state’s legacy source', () => {
    expect(
      authorOfCurrentStatus([entry({ actorAdminUserId: 'admin-7', callerSource: 'shipment', source: 'payment' })], 'on_hold'),
    ).toBe('named_actor');
    expect(
      authorOfCurrentStatus([entry({ actorAdminUserId: 'admin-7', callerSource: null, source: 'payment' })], 'on_hold'),
    ).toBe('system');
  });

  it('reads a system actor from an entry naming neither an admin nor a customer', () => {
    expect(authorOfCurrentStatus([entry()], 'on_hold')).toBe('system');
  });

  it('reads an administrator from the admin user id the entry keeps', () => {
    expect(authorOfCurrentStatus([entry({ actorAdminUserId: 'admin-7' })], 'on_hold')).toBe(
      'named_actor',
    );
  });

  it('reads the customer acting for themselves, which is the impersonation column with no admin', () => {
    // The convention `returns` established and feature 085 followed: a buyer's
    // own action lands on the impersonation column with `actorAdminUserId`
    // null. It is not a system actor and must not read as one.
    expect(
      authorOfCurrentStatus([entry({ impersonatedCustomerAccountId: 'cust-3' })], 'on_hold'),
    ).toBe('named_actor');
  });

  it('reads an administrator acting on a customer behalf as a named actor', () => {
    expect(
      authorOfCurrentStatus(
        [entry({ actorAdminUserId: 'admin-7', impersonatedCustomerAccountId: 'cust-3' })],
        'on_hold',
      ),
    ).toBe('named_actor');
  });

  it('takes the latest entry, not the first or the loudest', () => {
    const records = [
      entry({ actedAt: AT(0), statusAfter: 'processing' }),
      entry({ actedAt: AT(200), statusAfter: 'on_hold', actorAdminUserId: 'admin-7' }),
      entry({ actedAt: AT(100), statusAfter: 'paid' }),
    ];
    expect(authorOfCurrentStatus(records, 'on_hold')).toBe('named_actor');
  });

  it('answers unknown for an order with no history at all', () => {
    // A hold that predates Phase D, when no payment-driven status change was
    // audited, or one whose history has been trimmed.
    expect(authorOfCurrentStatus([], 'on_hold')).toBe('unknown');
  });

  it('answers unknown when the latest entry describes some other status', () => {
    // A write that did not go through the transition seam has happened since,
    // so the history no longer describes the order. Reported as "no answer"
    // rather than as the author of a status the order has left.
    expect(authorOfCurrentStatus([entry({ statusAfter: 'processing' })], 'on_hold')).toBe('unknown');
  });

  it('answers unknown when the entry carries no readable status', () => {
    expect(authorOfCurrentStatus([entry({ statusAfter: null })], 'on_hold')).toBe('unknown');
  });

  /**
   * `actedAt` is stamped when the entry is built and there is no sequence
   * column, so two entries can share the latest instant. Picking one of them
   * arbitrarily would make the answer depend on row order; every entry at that
   * instant has to agree instead.
   */
  it('refuses to choose between two entries stamped at the same instant', () => {
    const tie = [
      entry({ actedAt: AT(500) }),
      entry({ actedAt: AT(500), actorAdminUserId: 'admin-7' }),
    ];
    expect(authorOfCurrentStatus(tie, 'on_hold')).toBe('named_actor');

    const disagreeingStatuses = [
      entry({ actedAt: AT(500) }),
      entry({ actedAt: AT(500), statusAfter: 'processing' }),
    ];
    expect(authorOfCurrentStatus(disagreeingStatuses, 'on_hold')).toBe('unknown');
  });
});

describe('currentStatusAuthors — one flat list, one answer per order', () => {
  it('groups a batched read by order and answers each from its own entries', () => {
    const records = [
      entry({ orderId: 'a', actedAt: AT(0), statusAfter: 'on_hold' }),
      entry({ orderId: 'b', actedAt: AT(0), statusAfter: 'on_hold', actorAdminUserId: 'admin-7' }),
      entry({ orderId: 'a', actedAt: AT(-100), statusAfter: 'new', actorAdminUserId: 'admin-7' }),
    ];
    const authors = currentStatusAuthors(
      records,
      new Map([
        ['a', 'on_hold'],
        ['b', 'on_hold'],
        ['c', 'on_hold'],
      ]),
    );

    expect(authors.get('a')).toBe('system');
    expect(authors.get('b')).toBe('named_actor');
    // Asked about, no entries: present as `unknown` rather than absent, so a
    // caller cannot read "not in the map" as a different fact.
    expect(authors.get('c')).toBe('unknown');
    expect(authors.size).toBe(3);
  });

  it('answers only the orders it was asked about, whatever the read returned', () => {
    const authors = currentStatusAuthors(
      [entry({ orderId: 'stranger' })],
      new Map([['a', 'on_hold']]),
    );
    expect([...authors.keys()]).toEqual(['a']);
  });
});

describe('movedOnlyByPayment (#905)', () => {
  const byPayment = (statusAfter: string, ms: number) => entry({ statusAfter, actedAt: AT(ms), callerSource: 'payment' });
  const byAdmin = (statusAfter: string, ms: number) => entry({ statusAfter, actedAt: AT(ms), actorAdminUserId: 'admin-7' });
  const at = (status: string, records: StatusTransitionRecord[]) => movedOnlyByPayment(records, { status, initialStatus: 'new' });

  it.each([
    ['at the initial status, with no history', 'new', [], true],
    ['moved by its payment', 'paid', [byPayment('paid', 1)], true],
    ['held by a decline, then paid', 'paid', [byPayment('on_hold', 1), byPayment('paid', 2)], true],
    ['taken back to the initial status by an operator, then paid', 'paid', [byPayment('on_hold', 1), byAdmin('new', 2), byPayment('paid', 3)], true],
    ['moved by an operator', 'processing', [byPayment('paid', 1), byAdmin('processing', 2)], false],
    ['worked on, then paid', 'paid', [byAdmin('processing', 1), byPayment('paid', 2)], false],
    ['moved by its shipment', 'shipment_sent', [entry({ statusAfter: 'shipment_sent', callerSource: 'shipment' })], false],
    ['moved, with no history', 'paid', [], false],
    ['at a status its history does not name', 'own_status', [byPayment('paid', 1)], false],
  ] as const)('an order %s: %s', (_what, status, records, expected) => {
    expect(at(status, [...records])).toBe(expected);
  });
});
