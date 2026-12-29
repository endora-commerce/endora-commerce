import { describe, expect, it } from 'vitest';
import {
  withdrawalAcknowledgementSendResultSchema,
  withdrawalAcknowledgementTextSchema,
  withdrawalStatementSchema,
} from '../src/returns.js';

/**
 * Issue #905 (owner ruling of 2026-12-29) — what the operator sees of a withdrawal's acknowledgement
 * and gets back from *Send the confirmation again*. Additive: a statement without the operator's
 * fields still parses.
 */
const STATEMENT = {
  id: '00000000-0000-4000-8000-000000000001',
  returnCaseId: '00000000-0000-4000-8000-000000000002',
  orderId: '00000000-0000-4000-8000-000000000003',
  channel: 'withdrawal_function',
  submittedAt: '2026-12-01T10:00:00.000Z',
  consumerName: 'Ewa Nowak',
  confirmationEmail: 'ewa@example.test',
  orderNumber: 'ORD-1',
  scope: 'whole_order',
  lines: [],
  notIncludedLines: [],
  withinStatutoryPeriod: true,
  periodEndsAt: null,
  acknowledgementSentAt: null,
};

describe('the acknowledgement of a withdrawal, for the operator', () => {
  it('a statement parses with and without how its acknowledgement went', () => {
    expect(withdrawalStatementSchema.parse(STATEMENT)).not.toHaveProperty('acknowledgementDelivery');
    const delivery = { attempts: 6, lastAttemptAt: '2026-12-02T10:00:00.000Z', lastFailure: 'failed', hasAddress: true, addressErased: false };
    expect(withdrawalStatementSchema.parse({ ...STATEMENT, acknowledgementDelivery: delivery }).acknowledgementDelivery).toEqual(delivery);
    expect(() =>
      withdrawalStatementSchema.parse({ ...STATEMENT, acknowledgementDelivery: { ...delivery, lastFailure: 'whatever' } }),
    ).toThrow();
  });

  it('the result of a send says whether it went out and why not', () => {
    expect(withdrawalAcknowledgementSendResultSchema.parse({ sent: true, reason: null })).toEqual({ sent: true, reason: null });
    expect(withdrawalAcknowledgementSendResultSchema.parse({ sent: false, reason: 'no_recipient' }).reason).toBe('no_recipient');
  });

  it('the text the shop sends itself has its language, a subject and the body', () => {
    expect(withdrawalAcknowledgementTextSchema.parse({ language: 'pl-PL', subject: 'S', text: 'T' })).toEqual({ language: 'pl-PL', subject: 'S', text: 'T' });
  });
});
