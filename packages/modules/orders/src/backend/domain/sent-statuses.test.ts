import { describe, expect, it } from 'vitest';
import { SEEDED_SENT_STATUS, sentStatusCodes } from './sent-statuses.js';
import { ORDER_STATUS_COMPLETED } from './order-status-graph.js';

/** Issue #3841 — the statuses in which the goods of an order have left the seller. */
describe('sentStatusCodes', () => {
  it('is the seeded sent status and completed by default', () => {
    expect(SEEDED_SENT_STATUS).toBe('shipment_sent');
    expect([...sentStatusCodes()].sort()).toEqual(['completed', 'shipment_sent']);
  });

  it('takes another sent status, and keeps completed beside it', () => {
    expect([...sentStatusCodes('dispatched')].sort()).toEqual(['completed', 'dispatched']);
  });

  it('always includes completed, also when it is the sent status itself', () => {
    expect(sentStatusCodes('anything').has(ORDER_STATUS_COMPLETED)).toBe(true);
    expect([...sentStatusCodes(ORDER_STATUS_COMPLETED)]).toEqual([ORDER_STATUS_COMPLETED]);
  });
});
