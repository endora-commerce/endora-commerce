import { describe, expect, it } from 'vitest';
import { sentWindowOf } from './sent-moment.js';

/**
 * Issue #3898 — when the pieces of an order sent before they were taken off left the warehouse: the
 * earliest audited entry into a sent status, else a window bounded by what the order row says.
 */
const at = (day: number): Date => new Date(Date.UTC(2026, 10, day));
const SENT = new Set(['shipment_sent', 'completed']);

describe('sentWindowOf (issue #3898)', () => {
  const order = { placedAt: at(2), createdAt: at(2), completedAt: null, sentAt: null };

  it('is the earliest entry into a sent status, exactly', () => {
    const window = sentWindowOf(
      {
        ...order,
        transitions: [
          { actedAt: at(3), status: 'on_hold' },
          { actedAt: at(5), status: 'completed' },
          { actedAt: at(4), status: 'shipment_sent' },
        ],
        placements: [],
      },
      SENT,
      at(20),
    );
    expect(window).toEqual({ from: at(4), to: at(4), exact: true });
  });

  it('is the placement when the order was placed straight into a sent status', () => {
    expect(
      sentWindowOf({ ...order, transitions: [{ actedAt: at(6), status: 'completed' }], placements: [{ actedAt: at(2), status: 'shipment_sent' }] }, SENT, at(20)),
    ).toEqual({ from: at(2), to: at(2), exact: true });
  });

  it('ignores an entry that names no sent status, or none at all', () => {
    expect(
      sentWindowOf({ ...order, transitions: [{ actedAt: at(3), status: null }], placements: [{ actedAt: at(2), status: 'new' }] }, SENT, at(20)),
    ).toEqual({ from: at(2), to: at(20), exact: false });
  });

  it('is bounded by the first completion when nothing records the sending', () => {
    expect(sentWindowOf({ ...order, completedAt: at(9), transitions: [], placements: [] }, SENT, at(20))).toEqual({
      from: at(2),
      to: at(9),
      exact: false,
    });
    expect(sentWindowOf({ ...order, completedAt: at(25), transitions: [], placements: [] }, SENT, at(20))).toEqual({
      from: at(2),
      to: at(20),
      exact: false,
    });
  });

  it('starts at the earlier of the placement and the row, and never ends before it starts', () => {
    expect(
      sentWindowOf({ placedAt: at(4), createdAt: at(3), completedAt: null, sentAt: null, transitions: [], placements: [] }, SENT, at(20)),
    ).toEqual({ from: at(3), to: at(20), exact: false });
    expect(
      sentWindowOf({ placedAt: at(22), createdAt: at(22), completedAt: null, sentAt: null, transitions: [], placements: [] }, SENT, at(20)),
    ).toEqual({ from: at(22), to: at(22), exact: false });
  });

  it('is sent_at when the order has one, over any entry: the goods left then, whatever the switch said', () => {
    expect(
      sentWindowOf(
        { ...order, sentAt: at(7), transitions: [{ actedAt: at(4), status: 'shipment_sent' }], placements: [] },
        SENT,
        at(20),
      ),
    ).toEqual({ from: at(7), to: at(7), exact: true });
    // Also after the upper bound: an order sent after the upgrade with the switch off.
    expect(sentWindowOf({ ...order, sentAt: at(25), transitions: [], placements: [] }, SENT, at(20))).toEqual({
      from: at(25),
      to: at(25),
      exact: true,
    });
  });

  it('runs from the first to the last sending when the order was moved back out of a sent status and sent again', () => {
    const window = sentWindowOf(
      {
        ...order,
        transitions: [
          { actedAt: at(3), status: 'shipment_sent' },
          { actedAt: at(4), status: 'on_hold' },
          { actedAt: at(6), status: 'shipment_sent' },
          // A move from one sent status to another is no new sending.
          { actedAt: at(8), status: 'completed' },
        ],
        placements: [],
      },
      SENT,
      at(20),
    );
    expect(window).toEqual({ from: at(3), to: at(6), exact: false });
  });

  it('takes sent_at as exact only when the history shows no second sending', () => {
    const resent = {
      ...order,
      sentAt: at(3),
      transitions: [
        { actedAt: at(3), status: 'shipment_sent' },
        { actedAt: at(4), status: 'on_hold' },
        { actedAt: at(7), status: 'shipment_sent' },
      ],
      placements: [],
    };
    expect(sentWindowOf(resent, SENT, at(20))).toEqual({ from: at(3), to: at(7), exact: false });
    // A sent_at earlier than the recorded sendings starts the window.
    expect(sentWindowOf({ ...resent, sentAt: at(2) }, SENT, at(20))).toEqual({ from: at(2), to: at(7), exact: false });
  });
});
