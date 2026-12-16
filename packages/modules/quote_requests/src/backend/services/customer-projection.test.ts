import { describe, expect, it } from 'vitest';
import { CUSTOMER_ITEM_KEYS, customerEventPayload, customerEventsOf, pickKeys } from './customer-projection.js';
import { customerSeparators } from './quote-separators.js';

/** Feature 153 (owner answer Q4) — a quote PDF's delivery is the administrators' record, never the customer's. */
describe('customerEventsOf', () => {
  it('leaves the pdf-sent events out of a customer reply and keeps every other one', () => {
    const events = [{ eventType: 'submitted' }, { eventType: 'pdf-sent' }, { eventType: 'approved' }] as const;
    expect(customerEventsOf(events).map((e) => e.eventType)).toEqual(['submitted', 'approved']);
  });
});

/** Feature 162 (owner answer Q5) — a carry skip names keys of possibly internal fields: administrators only. */
describe('customerEventsOf — custom-field carry skips', () => {
  it('leaves the custom-field-carry-skipped events out of a customer reply', () => {
    const events = [{ eventType: 'submitted' }, { eventType: 'custom-field-carry-skipped' }] as const;
    expect(customerEventsOf(events).map((e) => e.eventType)).toEqual(['submitted']);
  });
});

/**
 * `specs/192-quote-request-draft-share/` (FR-012, R-14) — the customer's history
 * of an operator quote starts at the share: the creation, the automatic note and
 * every edit made while it was unshared stay the operators'.
 */
describe('customerEventsOf — the history starts at the share', () => {
  const SHARED_AT = new Date('2026-11-20T10:00:00Z');

  it('keeps exactly the events from the `shared` event on for a shared operator quote', () => {
    const events = [
      { id: 'a', eventType: 'created' },
      { id: 'b', eventType: 'note-added' },
      { id: 'c', eventType: 'modified' },
      { id: 'd', eventType: 'shared' },
      { id: 'e', eventType: 'modified' },
      { id: 'f', eventType: 'customer-accepted-revision' },
    ] as const;
    expect(customerEventsOf(events, SHARED_AT).map((e) => e.id)).toEqual(['d', 'e', 'f']);
  });

  it('still leaves the admin-only events out after the share', () => {
    const events = [
      { eventType: 'created' },
      { eventType: 'shared' },
      { eventType: 'pdf-sent' },
      { eventType: 'custom-field-carry-skipped' },
      { eventType: 'approved' },
    ] as const;
    expect(customerEventsOf(events, SHARED_AT).map((e) => e.eventType)).toEqual(['shared', 'approved']);
  });

  it('keeps every customer-visible event of a quote that was never unshared', () => {
    const events = [{ eventType: 'created' }, { eventType: 'note-added' }, { eventType: 'modified' }] as const;
    expect(customerEventsOf(events, null).map((e) => e.eventType)).toEqual(['created', 'note-added', 'modified']);
    expect(customerEventsOf(events).map((e) => e.eventType)).toEqual(['created', 'note-added', 'modified']);
  });

  it('shows nothing from before a share it cannot find (fails closed)', () => {
    const events = [{ eventType: 'created' }, { eventType: 'modified' }] as const;
    expect(customerEventsOf(events, SHARED_AT)).toEqual([]);
  });
});

/**
 * `specs/199-quote-request-parties/` data-model §2, hole 5 (review item 6, QA M1) — a customer
 * reads a party change only as "contact person changed": a `parties-changed` entry that changed
 * the contact, without ids or names. A payer or branch change and a fill are the operators'.
 */
describe('customerEventsOf — party changes (199)', () => {
  const CONTACT = { before: '00000000-0000-4000-8000-0000000000c1', after: '00000000-0000-4000-8000-0000000000c2' };
  const PAYER = { before: '00000000-0000-4000-8000-0000000000a1', after: '00000000-0000-4000-8000-0000000000a2' };

  it('keeps a contact change, drops a payer-only change and every fill', () => {
    const events = [
      { eventType: 'submitted', payload: {} },
      { eventType: 'parties-changed', payload: { type: 'parties-changed', contact: CONTACT } },
      { eventType: 'parties-changed', payload: { type: 'parties-changed', payer: PAYER } },
      { eventType: 'parties-filled', payload: { type: 'parties-filled', payer: { before: null, after: PAYER.after } } },
      { eventType: 'parties-changed', payload: { type: 'parties-changed', contact: CONTACT, payer: PAYER } },
    ];
    expect(customerEventsOf(events).map((e) => [e.eventType, Object.keys(e.payload)])).toEqual([
      ['submitted', []],
      ['parties-changed', ['type', 'contact']],
      ['parties-changed', ['type', 'contact', 'payer']],
    ]);
  });

  it('a kept contact change carries no id: the payload a customer reads is its type alone', () => {
    const payload = { type: 'parties-changed', contact: CONTACT, payer: PAYER, branch: PAYER };
    expect(customerEventPayload(payload, new Map())).toEqual({ type: 'parties-changed' });
  });

  it('a change made while the quote was unshared stays before the share’s cut', () => {
    const events = [
      { eventType: 'created', payload: {} },
      { eventType: 'parties-changed', payload: { type: 'parties-changed', contact: CONTACT } },
      { eventType: 'shared', payload: {} },
    ];
    expect(customerEventsOf(events, new Date('2026-12-02T00:00:00.000Z')).map((e) => e.eventType)).toEqual(['shared']);
  });
});

/** `specs/208-quote-line-editing/` T016 (FR-001, FR-023 as amended, D2). */
describe('spec 208 — the customer reply carries descriptions and the separators of shown sections', () => {
  it('lists lineDescription among the customer item keys', () => {
    expect(CUSTOMER_ITEM_KEYS).toContain('lineDescription');
    const item = { id: 'i', lineDescription: 'D', referencePrice: 1 } as Record<string, unknown>;
    expect(pickKeys(item, CUSTOMER_ITEM_KEYS as never)).toMatchObject({ lineDescription: 'D' });
  });

  it('keeps the separators of a section holding a line and drops those of an empty group', () => {
    const separators = [
      { id: 'a', groupId: 'g1' },
      { id: 'b', groupId: 'g-empty' },
      { id: 'c', groupId: null },
    ];
    expect(customerSeparators(separators, [{ groupId: 'g1' }, { groupId: null }]).map((s) => s.id)).toEqual(['a', 'c']);
    expect(customerSeparators(separators, [{ groupId: 'g1' }]).map((s) => s.id)).toEqual(['a']);
  });
});

describe('213 — related-quote ids in a customer payload (FR-023, research R-04; T013)', () => {
  const SOURCE = '00000000-0000-4000-8000-0000000000a1';
  const NEW = '00000000-0000-4000-8000-0000000000a2';
  const payload = { type: 're-submitted', sourceRfqId: SOURCE, newRfqId: NEW, baseRfqId: SOURCE, supersededByRfqId: NEW };

  it('keeps sourceRfqId and newRfqId only for a quote this customer may open', () => {
    expect(customerEventPayload(payload, new Map())).toEqual({ type: 're-submitted' });
    expect(customerEventPayload(payload, new Map([[SOURCE, {}]]))).toEqual({ type: 're-submitted', sourceRfqId: SOURCE });
    expect(customerEventPayload(payload, new Map([[SOURCE, {}], [NEW, {}]]))).toEqual({
      type: 're-submitted',
      sourceRfqId: SOURCE,
      newRfqId: NEW,
    });
  });

  it('never carries baseRfqId or supersededByRfqId, even when the quote is readable', () => {
    const out = customerEventPayload(payload, new Map([[SOURCE, {}], [NEW, {}]]));
    expect(out).not.toHaveProperty('baseRfqId');
    expect(out).not.toHaveProperty('supersededByRfqId');
  });

  it('drops a malformed id, and reads an id in upper case as the stored one', () => {
    expect(customerEventPayload({ type: 'created', sourceRfqId: 'nope' }, new Map([[SOURCE, {}]]))).toEqual({ type: 'created' });
    expect(customerEventPayload({ type: 'created', sourceRfqId: SOURCE.toUpperCase() }, new Map([[SOURCE, {}]]))).toEqual({
      type: 'created',
      sourceRfqId: SOURCE.toUpperCase(),
    });
  });
});
