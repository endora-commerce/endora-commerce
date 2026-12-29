import { describe, expect, it } from 'vitest';
import type { ReturnWithdrawalStatement } from '../entities/return-withdrawal-statement.entity.js';
import { withdrawalStatementOf } from './withdrawal-statement.js';

/** Issue #905 (owner ruling of 2026-12-29) — the operator sees how the acknowledgement went; nobody else does. */
const row = (over: Partial<ReturnWithdrawalStatement> = {}): ReturnWithdrawalStatement =>
  ({
    id: '00000000-0000-4000-8000-000000000001',
    returnCaseId: '00000000-0000-4000-8000-000000000002',
    orderId: '00000000-0000-4000-8000-000000000003',
    channel: 'withdrawal_function',
    submittedAt: new Date('2026-12-01T10:00:00Z'),
    consumerName: 'Ewa Nowak',
    confirmationEmail: 'ewa@example.test',
    orderNumber: 'ORD-1',
    scope: 'whole_order',
    lines: [],
    notIncludedLines: null,
    withinStatutoryPeriod: true,
    periodEndsAt: null,
    acknowledgementSentAt: null,
    acknowledgementAttempts: 6,
    acknowledgementLastAttemptAt: new Date('2026-12-02T10:00:00Z'),
    acknowledgementLastFailure: 'no_transport',
    ...over,
  }) as ReturnWithdrawalStatement;

describe('a withdrawal statement as an API answers it', () => {
  it('tells the operator how its acknowledgement went', () => {
    expect(withdrawalStatementOf(row(), { operatorView: true }).acknowledgementDelivery).toEqual({
      attempts: 6,
      lastAttemptAt: '2026-12-02T10:00:00.000Z',
      lastFailure: 'no_transport',
      hasAddress: true,
      addressErased: false,
    });
  });

  it('says the address was erased once the customer’s data is', () => {
    const erased = withdrawalStatementOf(row({ confirmationEmail: null, consumerName: null }), { operatorView: true, personalDataErased: true });
    expect(erased.acknowledgementDelivery).toMatchObject({ hasAddress: false, addressErased: true });
  });

  it('tells the customer nothing of it', () => {
    expect(withdrawalStatementOf(row())).not.toHaveProperty('acknowledgementDelivery');
  });
});
