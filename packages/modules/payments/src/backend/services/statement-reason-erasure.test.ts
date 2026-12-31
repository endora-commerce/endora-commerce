import { describe, expect, it, vi } from 'vitest';
import { StatementReasonErasure } from './statement-reason-erasure.js';

/** Issue #3915 — what `payments` lets the erasure pass of `returns` do, and checks for itself. */
const build = (account: { anonymizedAt: Date | null; organizationId: string } | null) => {
  const subject = vi.fn();
  const ledger = {
    eraseStatementReasons: vi.fn(async (_keys: readonly string[], ofSubject?: (ids: readonly string[]) => Promise<ReadonlySet<string>>) => {
      subject([...(await ofSubject!(['order-own', 'order-colleague', 'order-other']))]);
      return 1;
    }),
  };
  const orders = {
    findByIds: async () => [
      { id: 'order-own', placedByCustomerAccountId: 'account-1', organizationId: 'org-1' },
      { id: 'order-colleague', placedByCustomerAccountId: 'account-2', organizationId: 'org-1' },
      { id: 'order-other', placedByCustomerAccountId: 'account-3', organizationId: 'org-2' },
    ],
  };
  return { port: new StatementReasonErasure({ findById: async () => account } as never, orders as never, ledger), ledger, subject };
};

describe('paymentStatementReasonErasurePort', () => {
  it('refuses an account that is not anonymised, and clears nothing', async () => {
    const { port, ledger } = build({ anonymizedAt: null, organizationId: 'org-1' });
    await expect(port.eraseForAccount('account-1', ['case-1'])).rejects.toThrow(/not anonymised/);
    expect(ledger.eraseStatementReasons).not.toHaveBeenCalled();
  });

  it.each([
    ['anonymised', { anonymizedAt: new Date(), organizationId: 'org-1' }, ['order-own', 'order-colleague']],
    ['without a record', null, ['order-own']],
  ])('clears the reasons of an account %s, for its own orders only', async (_label, account, orders) => {
    const { port, ledger, subject } = build(account);
    await expect(port.eraseForAccount('account-1', ['case-1'])).resolves.toBe(1);
    expect(ledger.eraseStatementReasons.mock.calls[0]![0]).toEqual(['case-1']);
    expect(subject).toHaveBeenCalledWith(orders);
  });
});
