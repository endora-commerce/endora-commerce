import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import en from '../../../../packages/modules/returns/i18n/en.json';
import pl from '../../../../packages/modules/returns/i18n/pl.json';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
 * until 30 days after payout) — the dialog that deletes a customer says so, and only when it applies.
 */
const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: { get: (...args: unknown[]) => getSpy(...args) },
}));

const { INERT_SAVE_SESSION } = await import('@endora-commerce/admin-kit/lib');
const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const { CustomerDeleteRefundAccount } = await import('../../../../packages/modules/returns/src/admin/zones/CustomerDeleteRefundAccount');
const { contributions } = await import('../../../../packages/modules/returns/src/admin/index');

const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000c1';
const URL = `/api/v1/admin/returns/customer-accounts/${CUSTOMER_ID}/refund-accounts-kept`;
const SENTENCE = en['customerDelete.refundAccountKept'];

function show(permissions = ['returns:read']): void {
  renderWithI18n(
    withSession(<CustomerDeleteRefundAccount customerId={CUSTOMER_ID} saveSession={INERT_SAVE_SESSION} />, {
      session: adminSession({ permissions }),
      presence: modulePresence({ present: ['returns'] }),
    }),
    { returns: en },
  );
}

beforeEach(() => {
  getSpy.mockReset();
});

describe('CustomerDeleteRefundAccount', () => {
  it('is contributed to the dialog that deletes a customer, for those who may read returns', () => {
    expect(contributions.zones).toEqual(
      expect.arrayContaining([expect.objectContaining({ zone: 'customer.delete.choices', requiredPermission: 'returns:read' })]),
    );
  });

  it('says, when a refund is still owed, that its account number is kept until 30 days after the payout', async () => {
    getSpy.mockResolvedValue({ data: { count: 2 } });
    show();
    expect(await screen.findByText(SENTENCE)).toBeInTheDocument();
    expect(getSpy).toHaveBeenCalledWith(URL);
    expect(SENTENCE).toMatch(/30 days after/);
    expect(pl['customerDelete.refundAccountKept']).toMatch(/30 dni/);
  });

  it.each([
    ['nothing is owed', () => Promise.resolve({ data: { count: 0 } })],
    ['the module was switched off meanwhile', () => Promise.reject(new ApiError(503, { error: { code: 'MODULE_DISABLED', message: 'off' } } as never))],
  ])('says nothing when %s', async (_why, answer) => {
    getSpy.mockImplementation(answer);
    show();
    await vi.waitFor(() => expect(getSpy).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says it when it cannot be read, as the newsletter’s question beside it does', async () => {
    getSpy.mockRejectedValue(new ApiError(500, { error: { code: 'INTERNAL', message: 'No.' } } as never));
    show();
    expect(await screen.findByText(en['customerDelete.refundAccountReadFailed'])).toHaveAttribute('role', 'alert');
  });
});
