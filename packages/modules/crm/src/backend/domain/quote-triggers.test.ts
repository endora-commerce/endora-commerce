import { describe, expect, it } from 'vitest';
import { triggerReason, triggersOf, triggersOwedBy, type TriggerQuoteFacts } from './quote-triggers.js';

const SHARED_AT = '2026-12-01T10:00:00.000Z';

/** An operator's quote, shared with the customer. */
const operatorShared: TriggerQuoteFacts = {
  sharedWithCustomer: true,
  sharedAt: SHARED_AT,
  canceledBy: null,
  cancellationReason: null,
};
/** A customer's request: with the customer from the start, never shared by an operator. */
const customerRequest: TriggerQuoteFacts = { ...operatorShared, sharedAt: null };
/** An operator's draft, never shown to the customer. */
const draft: TriggerQuoteFacts = { ...operatorShared, sharedWithCustomer: false, sharedAt: null };

const unfired = { sharedTriggerAt: null };
const fired = { sharedTriggerAt: SHARED_AT };

describe('superseded — specs/213-quote-base-document/ (FR-030 – FR-032, research R-09)', () => {
  it('rfq.superseded.v1 fires superseded, whatever the pair has fired', () => {
    expect(triggersOf('superseded', operatorShared, unfired)).toEqual(['superseded']);
    expect(triggersOf('superseded', operatorShared, fired)).toEqual(['superseded']);
    expect(triggersOf('superseded', draft, unfired)).toEqual(['superseded']);
  });

  it('a Superseded record owes shared when it was shared, then superseded', () => {
    expect(triggersOwedBy({ ...operatorShared, status: 'Superseded', payerFixedAt: null, approvedAt: null })).toEqual(['shared', 'superseded']);
  });

  it('a Superseded record accepted before it was closed owes shared, accepted, then superseded: it lands in the accepted stage first', () => {
    expect(
      triggersOwedBy({ ...operatorShared, status: 'Superseded', payerFixedAt: SHARED_AT, approvedAt: SHARED_AT }),
    ).toEqual(['shared', 'accepted', 'superseded']);
  });

  it('an operator draft closed unseen owes superseded only', () => {
    expect(triggersOwedBy({ ...draft, status: 'Superseded', payerFixedAt: null, approvedAt: null })).toEqual(['superseded']);
  });

  it('approvedAt is read only for a Superseded record: an Approved one owes accepted as before', () => {
    expect(triggersOwedBy({ ...operatorShared, status: 'Approved', payerFixedAt: null, approvedAt: SHARED_AT })).toEqual(['shared', 'accepted']);
  });
});

describe('triggersOf — research R-06', () => {
  it('shared: rfq.shared.v1 fires it once', () => {
    expect(triggersOf('shared', operatorShared, unfired)).toEqual(['shared']);
    expect(triggersOf('shared', operatorShared, fired)).toEqual([]);
  });

  it('shared: the first modify of a quote that started shared is its first response, once', () => {
    expect(triggersOf('modified', customerRequest, unfired)).toEqual(['shared']);
    expect(triggersOf('modified', customerRequest, fired)).toEqual([]);
  });

  it('an operator draft’s rfq.modified.v1 does not fire shared', () => {
    expect(triggersOf('modified', draft, unfired)).toEqual([]);
  });

  it('a modify of a quote an operator shared fires nothing: its shared came from rfq.shared.v1', () => {
    expect(triggersOf('modified', operatorShared, unfired)).toEqual([]);
  });

  it('accepted: rfq.approved.v1, after shared when it is the first response', () => {
    expect(triggersOf('approved', operatorShared, fired)).toEqual(['accepted']);
    expect(triggersOf('approved', customerRequest, unfired)).toEqual(['shared', 'accepted']);
    expect(triggersOf('approved', customerRequest, fired)).toEqual(['accepted']);
  });

  it('rejected: cancelled by the customer', () => {
    expect(triggersOf('canceled', { ...operatorShared, canceledBy: 'customer' }, fired)).toEqual(['rejected']);
  });

  it('canceled: cancelled by an operator while the customer has it', () => {
    expect(triggersOf('canceled', { ...operatorShared, canceledBy: 'admin' }, fired)).toEqual(['canceled']);
  });

  it('H-8 (AQ-2 = A): an unanswered customer request an operator cancels is canceled', () => {
    expect(triggersOf('canceled', { ...customerRequest, canceledBy: 'admin' }, unfired)).toEqual(['canceled']);
  });

  it('draft_discarded: an operator cancels a quote never shared', () => {
    expect(triggersOf('canceled', { ...draft, canceledBy: 'admin' }, unfired)).toEqual(['draft_discarded']);
  });

  it('expired and converted', () => {
    expect(triggersOf('expired', operatorShared, fired)).toEqual(['expired']);
    expect(triggersOf('converted', operatorShared, fired)).toEqual(['converted']);
  });
});

describe('triggersOwedBy — the sweep’s catch-up (research R-07)', () => {
  const record = (facts: TriggerQuoteFacts, status: string, payerFixedAt: string | null = null) => ({
    ...facts,
    status,
    payerFixedAt,
  });

  it('owes shared for an operator share, or a first response seen on a quote that started shared', () => {
    expect(triggersOwedBy(record(operatorShared, 'Open'))).toEqual(['shared']);
    expect(triggersOwedBy(record(customerRequest, 'Open', SHARED_AT))).toEqual(['shared']);
    expect(triggersOwedBy(record(customerRequest, 'Open'))).toEqual([]);
    expect(triggersOwedBy(record(draft, 'Open', SHARED_AT))).toEqual([]);
  });

  it('owes the trigger of its status', () => {
    expect(triggersOwedBy(record(operatorShared, 'Approved'))).toEqual(['shared', 'accepted']);
    expect(triggersOwedBy(record(operatorShared, 'Completed'))).toEqual(['shared', 'converted']);
    expect(triggersOwedBy(record(operatorShared, 'Expired'))).toEqual(['shared', 'expired']);
    expect(triggersOwedBy(record({ ...operatorShared, canceledBy: 'customer' }, 'Canceled'))).toEqual([
      'shared',
      'rejected',
    ]);
    expect(triggersOwedBy(record({ ...draft, canceledBy: 'admin' }, 'Canceled'))).toEqual(['draft_discarded']);
  });
});

describe('triggerReason — FR-044, SEC-1 = A', () => {
  const sentence = 'The customer rejected the quote.';

  it('a customer’s rejection keeps their words in CRM and publishes none', () => {
    const reason = triggerReason('rejected', { ...operatorShared, cancellationReason: ' Too expensive ' }, sentence);
    expect(reason).toEqual({ stored: 'Too expensive', storedSentence: false, published: null, kind: 'customer_rejection' });
  });

  it('a rejection without words stores the trigger’s sentence, and still publishes nothing', () => {
    const reason = triggerReason('rejected', { ...operatorShared, cancellationReason: '   ' }, sentence);
    expect(reason).toEqual({ stored: sentence, storedSentence: true, published: null, kind: 'customer_rejection' });
  });

  it('an operator’s cancellation text is stored and published', () => {
    const byAdmin = { ...operatorShared, canceledBy: 'admin' as const, cancellationReason: 'Duplicate' };
    const reason = triggerReason('canceled', byAdmin, sentence);
    expect(reason).toEqual({
      stored: 'Duplicate',
      storedSentence: false,
      published: 'Duplicate',
      kind: 'operator_cancellation',
    });
    expect(
      triggerReason('draft_discarded', { ...draft, canceledBy: 'admin', cancellationReason: 'Typo' }, sentence).kind,
    ).toBe('operator_cancellation');
  });

  it('a cancellation whose canceller is unknown is the customer’s: stored, never published (SEC-1)', () => {
    const unknown = { ...operatorShared, canceledBy: null, cancellationReason: 'Words of someone' };
    expect(triggerReason('canceled', unknown, sentence)).toEqual({
      stored: 'Words of someone',
      storedSentence: false,
      published: null,
      kind: 'customer_rejection',
    });
    expect(triggerReason('draft_discarded', { ...draft, canceledBy: null }, sentence)).toEqual({
      stored: sentence,
      storedSentence: true,
      published: null,
      kind: 'customer_rejection',
    });
  });

  it('any other move carries the trigger’s sentence', () => {
    expect(triggerReason('expired', operatorShared, sentence)).toEqual({
      stored: sentence,
      storedSentence: true,
      published: sentence,
      kind: 'trigger',
    });
    expect(triggerReason('canceled', { ...operatorShared, canceledBy: 'admin' }, sentence).kind).toBe('trigger');
  });

  // Manual test of 2026-12-10, B3 — the history words the trigger's own sentence in the reader's
  // language, and only that one: a sentence the quote's own text took the place of stays as typed.
  it('marks a stored reason as the trigger’s sentence only when it is one', () => {
    expect(triggerReason('expired', operatorShared, null)).toMatchObject({ stored: null, storedSentence: false });
    expect(
      triggerReason('canceled', { ...operatorShared, canceledBy: 'admin', cancellationReason: sentence }, sentence),
    ).toMatchObject({ stored: sentence, storedSentence: false });
  });
});
