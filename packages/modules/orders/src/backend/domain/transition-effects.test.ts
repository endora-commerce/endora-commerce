import { describe, expect, it } from 'vitest';
import {
  effectsOwedByPaymentStatusChange,
  effectsOwedByStatusTransition,
  ownerOfEffect,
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

  // Issue #3841 — the sold pieces leave the stock the first time the order is seen sent.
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

    it('is owed once: an order already seen sent owes nothing on entering sent again', () => {
      const sentBefore = { ...onTransfer, sentAt: new Date('2026-12-01T00:00:00Z') };
      expect(effectsOwedByStatusTransition(sentBefore, 'shipment_sent', { from: 'processing' })).toEqual([]);
      expect(effectsOwedByStatusTransition(sentBefore, 'completed', { from: 'shipment_sent' })).toEqual([]);
    });

    it('is owed by an order sent before the upgrade the first time it leaves the sent status', () => {
      expect(effectsOwedByStatusTransition(onTransfer, 'on_hold', { from: 'shipment_sent' })).toEqual([consume]);
    });

    it('is owed beside the release when an order is cancelled from a sent status', () => {
      expect(effectsOwedByStatusTransition(onTransfer, 'cancelled', { from: 'shipment_sent' })).toEqual([
        consume,
        { effect: 'stock.release', reason: 'order_cancelled' },
      ]);
    });

    it('is not owed by a cancellation of an order never seen sent', () => {
      expect(effectsOwedByStatusTransition(onTransfer, 'cancelled', { from: 'processing' })).toEqual([
        { effect: 'stock.release', reason: 'order_cancelled' },
      ]);
    });

    it('is not owed again by a cancellation of an order already seen sent: the release consumes first', () => {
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
