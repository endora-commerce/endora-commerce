import { describe, expect, it, vi } from 'vitest';
import type { OrderReturnContext, OrganizationPermissionPort } from '@endora-commerce/contracts';
import { createDebitNoteEmail } from './debit-note-email.js';
import { ReturnCaseScope } from './return-case-scope.js';

const RC = { id: 'case', orderId: 'order', customerAccountId: 'filer', organizationId: 'org' };

function harness(buyer: string | null, may = false, available = true) {
  const can = vi.fn(async () => may);
  const emailForReturn = vi.fn(async () => undefined);
  const log = vi.fn();
  const email = createDebitNoteEmail({
    log,
    debitNote: { emailForReturn },
    available: () => available,
    orderContext: { getReturnContext: async () => ({ customerAccountId: buyer }) as OrderReturnContext },
    scope: new ReturnCaseScope({ can } as unknown as OrganizationPermissionPort),
  });
  return { email, emailForReturn, can, log };
}

/** Issue #3284 — the e-mail links the return only for a buyer who can open it. */
describe('createDebitNoteEmail', () => {
  it.each([
    ['the buyer who filed the return', 'filer', false, true],
    ["a colleague's return the buyer may read", 'buyer', true, true],
    ["a colleague's return the buyer may not read", 'buyer', false, false],
    ["a guest's order", null, true, false],
  ] as const)('%s', async (_label, buyer, may, buyerReadsReturn) => {
    const { email, emailForReturn, can } = harness(buyer, may);
    await expect(email(RC)).resolves.toBe(true);
    expect(emailForReturn).toHaveBeenCalledExactlyOnceWith({ returnCaseId: 'case', buyerReadsReturn });
    if (buyer === 'buyer') {
      expect(can).toHaveBeenCalledWith({ customerAccountId: 'buyer', organizationId: 'org', organizationRoleId: null }, 'returns.view_organization');
    }
  });

  it('decides anew at each attempt whether the buyer may open the return (#3513)', async () => {
    const { email, emailForReturn, can } = harness('buyer', true);
    emailForReturn.mockRejectedValueOnce(new Error('the mail server is down'));
    await expect(email(RC)).rejects.toThrow('the mail server is down');
    can.mockResolvedValue(false);
    await email(RC);
    expect(emailForReturn.mock.calls.map(([asked]: unknown[]) => (asked as { buyerReadsReturn: boolean }).buyerReadsReturn)).toEqual([true, false]);
  });

  it('asks nothing while invoices is off, or of a case without an order', async () => {
    const off = harness('filer', false, false);
    await expect(off.email(RC)).resolves.toBe(false);
    const none = harness('filer');
    await expect(none.email({ ...RC, orderId: null })).resolves.toBe(false);
    expect(off.emailForReturn).not.toHaveBeenCalled();
    expect(off.log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('was not sent'), { returnCaseId: 'case' });
    expect(none.log).not.toHaveBeenCalled();
    expect(none.emailForReturn).not.toHaveBeenCalled();
  });
});
