import { describe, expect, it } from 'vitest';
import {
  effectsOwedByPaymentStatusChange,
  effectsOwedByStatusTransition,
  ownerOfEffect,
  stampsSentAt,
} from './transition-effects.js';

/**
 * Which follow-ups a transition owes (`specs/142-order-transition-atomicity/`,
 * plan table *Which rows a transition writes*).
 */

const onCredit = { paymentMethodSnapshot: { kind: 'credit_limit' } };
const onTransfer = { paymentMethodSnapshot: { kind: 'bank_transfer' } };

describe('effectsOwedByStatusTransition', () => {
  it('a cancelled credit order owes the stock release and the credit release', () => {
    expect(effectsOwedByStatusTransition(onCredit, 'cancelled')).toEqual([
      { effect: 'stock.release', reason: 'order_cancelled' },
      { effect: 'credit.release', reason: 'order_cancelled' },
    ]);
  });

  it('any other cancelled order owes the stock release alone', () => {
    expect(effectsOwedByStatusTransition(onTransfer, 'cancelled')).toEqual([
      { effect: 'stock.release', reason: 'order_cancelled' },
    ]);
    expect(effectsOwedByStatusTransition({ paymentMethodSnapshot: null }, 'cancelled')).toEqual([
      { effect: 'stock.release', reason: 'order_cancelled' },
    ]);
  });

  it('every other lifecycle transition owes nothing — the lifecycle status `paid` included', () => {
    for (const to of ['new', 'processing', 'paid', 'shipped', 'on_hold', 'returned']) {
      expect(effectsOwedByStatusTransition(onCredit, to, { from: 'new' })).toEqual([]);
      expect(effectsOwedByStatusTransition(onTransfer, to, { from: 'new' })).toEqual([]);
    }
  });

  // Issue #3841 — the sold pieces leave the stock when the order enters a sent status from one that is not.
  describe('stock.consume', () => {
    const consume = { effect: 'stock.consume', reason: 'order_sent' };

    it('is owed when the order first enters the sent status, or completed', () => {
      expect(effectsOwedByStatusTransition(onTransfer, 'shipment_sent', { from: 'processing' })).toEqual([consume]);
      expect(effectsOwedByStatusTransition(onTransfer, 'completed', { from: 'paid' })).toEqual([consume]);
    });

    it('follows the configured sent status, and completed always counts', () => {
      const sent = new Set(['dispatched', 'completed']);
      expect(effectsOwedByStatusTransition(onTransfer, 'dispatched', { from: 'processing', sentStatusCodes: sent })).toEqual([consume]);
      expect(effectsOwedByStatusTransition(onTransfer, 'shipment_sent', { from: 'processing', sentStatusCodes: sent })).toEqual([]);
      expect(effectsOwedByStatusTransition(onTransfer, 'completed', { from: 'dispatched', sentStatusCodes: new Set(['completed']) })).toEqual([consume]);
    });

    // The coordinator's ruling B: owed only when the order enters a sent status from one that is not.
    it('is owed at each entry from a status that is not sent, also by an order already stamped', () => {
      const sentBefore = { ...onTransfer, sentAt: new Date('2026-12-01T00:00:00Z') };
      // Inventory takes nothing twice: an allocation already consumed is not consumed again.
      expect(effectsOwedByStatusTransition(sentBefore, 'shipment_sent', { from: 'processing' })).toEqual([consume]);
      expect(effectsOwedByStatusTransition(onTransfer, 'shipment_sent', { from: 'on_hold' })).toEqual([consume]);
    });

    it('is not owed while the order moves between sent statuses, stamped or not: an order sent before the upgrade is left to the settling', () => {
      const sentBefore = { ...onTransfer, sentAt: new Date('2026-12-01T00:00:00Z') };
      expect(effectsOwedByStatusTransition(sentBefore, 'completed', { from: 'shipment_sent' })).toEqual([]);
      expect(effectsOwedByStatusTransition(onTransfer, 'completed', { from: 'shipment_sent' })).toEqual([]);
    });

    it('is not owed when an order leaves a sent status', () => {
      expect(effectsOwedByStatusTransition(onTransfer, 'on_hold', { from: 'shipment_sent' })).toEqual([]);
    });

    it('is not owed by a cancellation from a sent status: the release consumes first only what a consume still owes', () => {
      expect(effectsOwedByStatusTransition(onTransfer, 'cancelled', { from: 'shipment_sent' })).toEqual([
        { effect: 'stock.release', reason: 'order_cancelled' },
      ]);
    });

    it('stamps sentAt at the entry that owes the consume, and only while it is unstamped', () => {
      const stamped = { sentAt: new Date('2026-12-01T00:00:00Z') };
      expect(stampsSentAt({}, 'shipment_sent', { from: 'processing' })).toBe(true);
      expect(stampsSentAt(stamped, 'shipment_sent', { from: 'processing' })).toBe(false);
      // An order sent before the upgrade, moving between sent statuses, stays unstamped.
      expect(stampsSentAt({}, 'completed', { from: 'shipment_sent' })).toBe(false);
      expect(stampsSentAt({}, 'on_hold', { from: 'shipment_sent' })).toBe(false);
    });

    it('is not owed by a cancellation of an order never seen sent', () => {
      expect(effectsOwedByStatusTransition(onTransfer, 'cancelled', { from: 'processing' })).toEqual([
        { effect: 'stock.release', reason: 'order_cancelled' },
      ]);
    });

    it('is not owed by a cancellation of an order already seen sent', () => {
      const sentBefore = { ...onTransfer, sentAt: new Date('2026-12-01T00:00:00Z') };
      expect(effectsOwedByStatusTransition(sentBefore, 'cancelled', { from: 'on_hold' })).toEqual([
        { effect: 'stock.release', reason: 'order_cancelled' },
      ]);
    });
  });
});

describe('effectsOwedByPaymentStatusChange', () => {
  it('a credit order marked paid owes the credit release', () => {
    expect(effectsOwedByPaymentStatusChange(onCredit, 'paid')).toEqual([
      { effect: 'credit.release', reason: 'invoice_paid' },
    ]);
  });

  it('an order that drew no credit owes nothing when marked paid', () => {
    expect(effectsOwedByPaymentStatusChange(onTransfer, 'paid')).toEqual([]);
  });

  it('no other payment status owes anything', () => {
    for (const to of ['refunded', 'awaiting_payment', 'deferred', 'failed']) {
      expect(effectsOwedByPaymentStatusChange(onCredit, to)).toEqual([]);
    }
  });
});

describe('ownerOfEffect', () => {
  it('names the module each release belongs to', () => {
    expect(ownerOfEffect('stock.release')).toBe('inventory');
    expect(ownerOfEffect('credit.release')).toBe('credit_limits');
    expect(ownerOfEffect('stock.consume')).toBe('inventory');
  });
});
