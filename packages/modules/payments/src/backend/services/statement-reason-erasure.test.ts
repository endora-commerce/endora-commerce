import { describe, expect, it, vi } from 'vitest';
import { StatementReasonErasure } from './statement-reason-erasure.js';

/** Issue #3915 — what `payments` lets the erasure pass of `returns` do, and checks for itself. */
const build = (account: { anonymizedAt: Date | null } | null) => {
  const ledger = { eraseStatementReasons: vi.fn(async () => 1), keysWithReasons: vi.fn(async () => ['case-1']) };
  return { port: new StatementReasonErasure({ findById: async () => account } as never, ledger), ledger };
};

describe('paymentStatementReasonErasurePort', () => {
  it('refuses an account that is not anonymised, and clears nothing', async () => {
    const { port, ledger } = build({ anonymizedAt: null });
    await expect(port.eraseForAccount('account-1', ['case-1'])).rejects.toThrow(/not anonymised/);
    expect(ledger.eraseStatementReasons).not.toHaveBeenCalled();
  });

  it.each([
    ['anonymised', { anonymizedAt: new Date() }],
    ['without a record', null],
  ])('clears the reasons of an account %s, whoever placed the order', async (_label, account) => {
    const { port, ledger } = build(account);
    await expect(port.eraseForAccount('account-1', ['case-1'])).resolves.toBe(1);
    expect(ledger.eraseStatementReasons).toHaveBeenCalledWith(['case-1']);
  });
});
