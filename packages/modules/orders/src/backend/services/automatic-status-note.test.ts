import { describe, expect, it } from 'vitest';
import type { OrderCommentSystemNote } from '@endora-commerce/contracts';
import { automaticStatusNoteBody, automaticStatusNoteMatches } from './automatic-status-note.js';

type Note = Extract<OrderCommentSystemNote, { kind: 'automatic_status_not_applied' }>;

/**
 * Issue #3976 — the English fallback of the internal note `orders` writes when
 * a payment or a shipment asked for a status the order could not be moved to.
 * The reader renders the note in its own language from the structured shape;
 * `body` is what a reader without a sentence for it shows.
 */
describe('automaticStatusNoteBody (#3976)', () => {
  const names = (code: string): string =>
    ({ paid: 'Paid', new: 'New', shipment_sent: 'Shipment Sent' })[code] ?? code;

  const note = (over: Partial<Note> = {}): Note => ({
    kind: 'automatic_status_not_applied',
    source: 'payment',
    refusal: 'unknown_status',
    to: 'shipment_ready',
    from: 'new',
    method: { code: 'transfer', name: 'Bank transfer' },
    ...over,
  });

  it('names a status that does not exist, the method and where the order stays', () => {
    expect(automaticStatusNoteBody(note(), names)).toBe(
      'A payment was recorded, but the order status "shipment_ready" set on payment method "Bank transfer" ' +
        'does not exist. The order stays in "New".',
    );
  });

  it('names a status that cannot be reached from the current one', () => {
    expect(automaticStatusNoteBody(note({ refusal: 'not_permitted', to: 'shipment_sent' }), names)).toBe(
      'A payment was recorded, but the order status "Shipment Sent" set on payment method "Bank transfer" ' +
        'cannot be reached from "New". The order stays in "New".',
    );
  });

  it('speaks of a shipment and a delivery method for a shipment', () => {
    expect(
      automaticStatusNoteBody(
        note({ source: 'shipment', refusal: 'not_permitted', to: 'paid', method: { code: 'courier', name: 'Courier' } }),
        names,
      ),
    ).toBe(
      'A shipment was recorded, but the order status "Paid" set on delivery method "Courier" ' +
        'cannot be reached from "New". The order stays in "New".',
    );
  });

  it('says "the method" when the order recorded none', () => {
    expect(automaticStatusNoteBody(note({ method: null }), names)).toBe(
      'A payment was recorded, but the order status "shipment_ready" set on the payment method ' +
        'does not exist. The order stays in "New".',
    );
  });
});

describe('automaticStatusNoteMatches (#3976)', () => {
  const base: Note = {
    kind: 'automatic_status_not_applied',
    source: 'payment',
    refusal: 'unknown_status',
    to: 'shipment_ready',
    from: 'new',
    method: null,
  };

  it('is one note per order, source, target and current status — a repeated webhook adds none', () => {
    expect(automaticStatusNoteMatches(base, { source: 'payment', to: 'shipment_ready', from: 'new' })).toBe(true);
  });

  it('is a new note once any of the three differs', () => {
    expect(automaticStatusNoteMatches(base, { source: 'shipment', to: 'shipment_ready', from: 'new' })).toBe(false);
    expect(automaticStatusNoteMatches(base, { source: 'payment', to: 'paid', from: 'new' })).toBe(false);
    expect(automaticStatusNoteMatches(base, { source: 'payment', to: 'shipment_ready', from: 'pending' })).toBe(false);
  });

  it('never matches another kind of note', () => {
    const carry = { kind: 'custom_field_carry_skipped' } as unknown as OrderCommentSystemNote;
    expect(automaticStatusNoteMatches(carry, { source: 'payment', to: 'shipment_ready', from: 'new' })).toBe(false);
    expect(automaticStatusNoteMatches(null, { source: 'payment', to: 'shipment_ready', from: 'new' })).toBe(false);
  });
});
