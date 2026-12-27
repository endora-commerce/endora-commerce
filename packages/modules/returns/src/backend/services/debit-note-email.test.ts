import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrganizationPermissionPort } from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import type { ReturnCase } from '../entities/return-case.entity.js';
import { createDebitNoteEmail, type DebitNoteEmailDeps } from './debit-note-email.js';
import { ReturnCaseScope } from './return-case-scope.js';

const RC = { id: 'case', orderId: 'order', customerAccountId: 'filer', organizationId: 'org' } as ReturnCase;

function harness(buyer: string | null, may = false) {
  const can = vi.fn(async () => may);
  const emailForReturn = vi.fn(async () => undefined);
  const email = createDebitNoteEmail({
    debitNote: { emailForReturn },
    orderContext: { getReturnContext: async () => ({ customerAccountId: buyer }) } as unknown as DebitNoteEmailDeps['orderContext'],
    scope: new ReturnCaseScope({ can } as unknown as OrganizationPermissionPort),
  });
  return { email, emailForReturn, can };
}

/** Issue #3284 — the e-mail links the return only for a buyer who can open it. */
describe('createDebitNoteEmail', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['the buyer who filed the return', 'filer', false, true],
    ["a colleague's return the buyer may read", 'buyer', true, true],
    ["a colleague's return the buyer may not read", 'buyer', false, false],
    ["a guest's order", null, true, false],
  ] as const)('%s', async (_label, buyer, may, buyerReadsReturn) => {
    const { email, emailForReturn, can } = harness(buyer, may);
    email(RC);
    await vi.waitFor(() => expect(emailForReturn).toHaveBeenCalledWith({ returnCaseId: 'case', buyerReadsReturn }));
    if (buyer === 'buyer') {
      expect(can).toHaveBeenCalledWith({ customerAccountId: 'buyer', organizationId: 'org', organizationRoleId: null }, 'returns.view_organization');
    }
  });

  it.each([
    ['failed', new Error('the mail server is down')],
    ['module_disabled', new ModuleDisabledError('invoices')],
  ])('is logged with its reason, and fails nobody, when it cannot be sent: %s', async (reason, error) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { email, emailForReturn } = harness('filer');
    emailForReturn.mockRejectedValueOnce(error);
    expect(() => email(RC)).not.toThrow();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.any(String), { returnCaseId: 'case', reason, error: error.message }));
  });
});
