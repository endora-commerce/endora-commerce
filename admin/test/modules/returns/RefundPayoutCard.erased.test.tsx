import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import en from '../../../../packages/modules/returns/i18n/en.json';
import pl from '../../../../packages/modules/returns/i18n/pl.json';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #905 — taking back the payout confirmation of an erased customer's case whose account number is
 * gone stays allowed; the dialog says that the number is no longer on the case and that the operator
 * has to ask the customer for it.
 */
const putSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: { put: (...args: unknown[]) => putSpy(...args) },
}));

const { RefundPayoutCard } = await import('../../../../packages/modules/returns/src/admin/components/RefundPayoutCard');

const PAID_OUT = { amount: 30, paidOutAt: '2026-11-01T10:00:00.000Z', by: null };

function show(accountGone: boolean): { onChanged: ReturnType<typeof vi.fn> } {
  const onChanged = vi.fn(async () => undefined);
  renderWithI18n(
    withSession(<RefundPayoutCard caseId="r1" payout={PAID_OUT} currency="PLN" canWrite accountGone={accountGone} onChanged={onChanged} />, {
      session: adminSession({ permissions: ['returns:read', 'returns:write'] }),
      presence: modulePresence({ present: ['returns'] }),
    }),
    { returns: en },
  );
  return { onChanged };
}

beforeEach(() => {
  putSpy.mockReset().mockResolvedValue({ data: { amount: 30, paidOutAt: null, by: null } });
});

describe('RefundPayoutCard — the case of a customer who deleted their account', () => {
  it('asks first, saying the number is no longer on the case, and takes the confirmation back', async () => {
    const { onChanged } = show(true);
    await userEvent.click(screen.getByRole('button', { name: en['detail.refundPayout.takeBack'] }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(en['detail.refundPayout.takeBackAccountGone'])).toBeInTheDocument();
    expect(putSpy).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole('button', { name: en['detail.refundPayout.takeBack'] }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(putSpy).toHaveBeenCalledWith('/api/v1/admin/returns/r1/refund-payout', { paidOut: false });
    expect(pl['detail.refundPayout.takeBackAccountGone']).toMatch(/klient/);
  });

  it('changes nothing when the operator cancels', async () => {
    show(true);
    await userEvent.click(screen.getByRole('button', { name: en['detail.refundPayout.takeBack'] }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /cancel/i }));
    expect(putSpy).not.toHaveBeenCalled();
  });

  it('takes it back at once on any other case, as before', async () => {
    show(false);
    await userEvent.click(screen.getByRole('button', { name: en['detail.refundPayout.takeBack'] }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(putSpy).toHaveBeenCalledWith('/api/v1/admin/returns/r1/refund-payout', { paidOut: false }));
  });
});
