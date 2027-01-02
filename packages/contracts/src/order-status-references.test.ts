import { describe, expect, it } from 'vitest';
import { orderStatusReferenceRefusal, type KnownOrderStatuses, type OrderStatusReference } from './order-status-references.js';

/**
 * Issue #3976 — the one statement of which order statuses a payment or delivery
 * method save may store; both method modules raise what it answers.
 */
const known: KnownOrderStatuses = new Map([
  ['new', { isTerminal: false }],
  ['paid', { isTerminal: false }],
  ['cancelled', { isTerminal: true }],
]);

const ref = (over: Partial<OrderStatusReference>): OrderStatusReference => ({
  field: 'statusOnSuccess',
  value: 'paid',
  stored: 'paid',
  sent: true,
  ...over,
});

describe('orderStatusReferenceRefusal (#3976)', () => {
  it('lets a save through that changes nothing, even over a deleted stored status', () => {
    expect(orderStatusReferenceRefusal([ref({ value: 'gone', stored: 'gone' })], known)).toBeNull();
    expect(orderStatusReferenceRefusal([ref({ value: 'gone', stored: 'gone', sent: false })], known)).toBeNull();
  });

  it('refuses a sent status the shop does not have, naming the field', () => {
    expect(orderStatusReferenceRefusal([ref({ value: 'gone' })], known)).toEqual({
      kind: 'rejected',
      message: 'The order status "gone" does not exist. Choose another status.',
      details: [{ path: 'statusOnSuccess', issue: 'Unknown order status "gone".' }],
      messageKey: 'orderStatusRefusals.unknown',
      params: { code: 'gone' },
    });
  });

  it('names a default a new method would get as the default', () => {
    const refusal = orderStatusReferenceRefusal([ref({ value: 'gone', stored: null, sent: false })], known);
    expect(refusal).toMatchObject({ kind: 'rejected', messageKey: 'orderStatusRefusals.unknownDefault' });
  });

  it('refuses a terminal pending status newly set, and answers several problems at once', () => {
    const terminal = ref({ field: 'statusOnPending', value: 'cancelled', stored: 'new', mustNotBeTerminal: true });
    expect(orderStatusReferenceRefusal([terminal], known)).toMatchObject({
      kind: 'rejected',
      messageKey: 'orderStatusRefusals.terminalPending',
    });
    expect(orderStatusReferenceRefusal([terminal, ref({ value: 'gone' })], known)).toMatchObject({
      kind: 'rejected',
      messageKey: 'orderStatusRefusals.several',
      details: [{ path: 'statusOnPending' }, { path: 'statusOnSuccess' }],
    });
  });

  it('refuses a changed status while the statuses cannot be read, and nothing else', () => {
    expect(orderStatusReferenceRefusal([ref({ value: 'new', stored: 'paid' })], null)).toMatchObject({
      kind: 'unavailable',
      field: 'statusOnSuccess',
    });
    expect(orderStatusReferenceRefusal([ref({})], null)).toBeNull();
    expect(orderStatusReferenceRefusal([ref({ stored: null, sent: false })], null)).toBeNull();
  });
});
