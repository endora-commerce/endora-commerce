import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import returnsEn from '../../../../packages/modules/returns/i18n/en.json';

/** Issue #3419 — the unconfirmed refund of a return that has ended. */

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { get: (...args: unknown[]) => api.get(...args), post: (...args: unknown[]) => api.post(...args) },
  };
});

const { ClosedCaseRefundCard } = await import('../../../../packages/modules/returns/src/admin/components/ClosedCaseRefundCard');
const { HeldByUnconfirmedRefunds, heldByReturns } = await import('../../../../packages/modules/returns/src/admin/components/HeldByUnconfirmedRefunds');

const BUNDLE = { ...passthroughBundle('core', ['returns.detail.actionFailed', 'common.action.cancel']), returns: returnsEn };
const text = (key: keyof typeof returnsEn): string => returnsEn[key];
const URL = '/api/v1/admin/returns/r1/refund-statement';
const UNCONFIRMED = { outcome: 'unconfirmed', amount: 100, currency: 'PLN', askedAt: '2026-08-01T10:00:00Z', reported: 0, statement: null };
const STATED = { by: 'Ada Admin', at: '2026-12-01T10:00:00Z', reason: 'Seen in the panel', reference: null, date: null };

async function show(refund: object | null, canWrite = true): Promise<void> {
  api.get.mockResolvedValue({ data: refund });
  renderWithI18n(<ClosedCaseRefundCard caseId="r1" settledAs="Credit" canWrite={canWrite} />, BUNDLE);
  await waitFor(() => expect(api.get).toHaveBeenCalledWith(URL));
}
const button = (key: keyof typeof returnsEn) => screen.getByRole('button', { name: text(key) });

beforeEach(() => {
  cleanup();
  api.get.mockReset();
  api.post.mockReset();
});

describe('the unconfirmed refund of a closed return', () => {
  it('shows nothing when there is nothing to say', async () => {
    await show(null);
    expect(screen.queryByText(text('detail.closedRefund.title'))).toBeNull();
  });

  it('shows nothing, and no error, when the refund cannot be read', async () => {
    api.get.mockRejectedValue(new ApiError(503, { error: { code: 'MODULE_DISABLED', message: 'payments is off' } } as never));
    const { container } = renderWithI18n(<ClosedCaseRefundCard caseId="r1" settledAs="Credit" canWrite />, BUNDLE);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(URL));
    expect(container.textContent).toBe('');
  });

  it('states that no refund was made, with the reason, once', async () => {
    await show(UNCONFIRMED);
    await screen.findByText(/nothing confirms its answer/);
    await userEvent.click(button('detail.closedRefund.stateNotMade'));
    await userEvent.click(button('detail.closedRefund.stateNotMade'));
    expect(screen.getByText(text('detail.closedRefund.reasonMissing'))).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();

    let answer = (_: unknown): void => undefined;
    api.post.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await userEvent.type(screen.getByLabelText(text('detail.closedRefund.reason')), ' Seen in the panel ');
    const send = button('detail.closedRefund.stateNotMade');
    fireEvent.click(send);
    fireEvent.click(send);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith(URL, { outcome: 'not_made', reason: 'Seen in the panel' });
    answer({ data: { ...UNCONFIRMED, outcome: 'not_made', statement: STATED } });
    expect(await screen.findByText(/Stated by Ada Admin/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('asks to confirm that a reported refund is another one, in the same form', async () => {
    await show({ ...UNCONFIRMED, reported: 40, reportedOnOtherPayments: [{ amount: 30, currency: 'PLN' }] });
    expect(await screen.findByText(/On other payments of this order.*30/)).toBeTruthy();
    await userEvent.click(button('detail.closedRefund.stateNotMade'));
    await userEvent.type(screen.getByLabelText(text('detail.closedRefund.reason')), 'x');
    await userEvent.click(button('detail.closedRefund.stateNotMade'));
    expect(screen.getByText(text('detail.closedRefund.reportedMissing'))).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
    api.post.mockResolvedValue({ data: { ...UNCONFIRMED, outcome: 'not_made', statement: STATED } });
    await userEvent.click(screen.getByRole('checkbox'));
    await userEvent.click(button('detail.closedRefund.stateNotMade'));
    expect(api.post).toHaveBeenCalledWith(URL, { outcome: 'not_made', reason: 'x', reportedSeen: 40 });
  });

  it('asks again when the provider reported another amount meanwhile', async () => {
    await show({ ...UNCONFIRMED, reported: 40 });
    await userEvent.click(button('detail.closedRefund.stateNotMade'));
    await userEvent.type(screen.getByLabelText(text('detail.closedRefund.reason')), 'x');
    await userEvent.click(screen.getByRole('checkbox'));
    api.post.mockRejectedValueOnce(
      new ApiError(409, { error: { code: 'RETURN_REFUND_STATEMENT_REFUSED', message: 'refused', details: { code: 'partly_reported' } } } as never),
    );
    api.get.mockResolvedValue({ data: { ...UNCONFIRMED, reported: 140 } });
    await userEvent.click(button('detail.closedRefund.stateNotMade'));
    expect(await screen.findByText(text('detail.closedRefund.reportedChanged'))).toBeTruthy();
    await waitFor(() => expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false));
    api.post.mockResolvedValue({ data: { ...UNCONFIRMED, outcome: 'not_made', statement: STATED } });
    await userEvent.click(screen.getByRole('checkbox'));
    await userEvent.click(button('detail.closedRefund.stateNotMade'));
    expect(api.post).toHaveBeenLastCalledWith(URL, { outcome: 'not_made', reason: 'x', reportedSeen: 140 });
  });

  it('warns for good of a refund that was made, with its reference and how the return ended', async () => {
    await show({ ...UNCONFIRMED, outcome: 'made', statement: { ...STATED, reference: 're_9', date: '2026-08-02' } });
    const warning = await screen.findByText(/paid beyond the outcome of this return/);
    expect(warning.textContent).toMatch(/100.*re_9.*Credit/);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('warns that more was refunded than is known of, with both amounts and the way to the payment', async () => {
    api.get.mockResolvedValue({ data: { ...UNCONFIRMED, outcome: 'settled', excess: { refunded: 200, accounted: 120 } } });
    renderWithI18n(
      <MemoryRouter>
        <ClosedCaseRefundCard caseId="r1" settledAs="Refund" canWrite orderId="o1" />
      </MemoryRouter>,
      BUNDLE,
    );
    expect((await screen.findByText(/may have been paid twice/)).textContent).toMatch(/200.*120/);
    expect(screen.getByRole('link', { name: text('detail.closedRefund.excessLink') })).toHaveAttribute('href', '/orders/o1');
    expect(screen.queryByText(/paid beyond the outcome/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  // Issue #3342 — the provider's word after the statement.
  it.each([
    [{}, /but the payment provider has since reported.*Ask the provider, and settle it with the customer outside the system/],
    [{ open: true }, /but the payment provider has since reported.*Ask the provider before you settle this return/],
  ])('warns of a refund reported after the statement, beside it, and offers nothing to state (%o)', async (more, says) => {
    await show({ ...UNCONFIRMED, reported: 100, reportedAfterStatement: true, statement: STATED, ...more });
    expect(await screen.findByText(says)).toBeTruthy();
    expect(screen.getByText(/Stated by Ada Admin/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('still says who stated it and when, once the reason was erased', async () => {
    await show({ ...UNCONFIRMED, outcome: 'not_made', statement: { ...STATED, reason: null } });
    expect((await screen.findByText(/Stated by Ada Admin/)).textContent).toMatch(/The reason was erased/);
  });

  it('shows the refusal and what is known now', async () => {
    await show(UNCONFIRMED);
    await screen.findByText(/nothing confirms its answer/);
    await userEvent.click(button('detail.closedRefund.stateNotMade'));
    await userEvent.type(screen.getByLabelText(text('detail.closedRefund.reason')), 'x');
    api.post.mockRejectedValue(new ApiError(409, { error: { code: 'RETURN_REFUND_STATEMENT_REFUSED', message: 'Ada Admin already stated it' } } as never));
    api.get.mockResolvedValue({ data: { ...UNCONFIRMED, outcome: 'not_made', statement: STATED } });
    await userEvent.click(button('detail.closedRefund.stateNotMade'));
    expect(await screen.findByText(/Stated by Ada Admin/)).toBeTruthy();
  });

  it('offers no statement to an operator who may only read', async () => {
    await show(UNCONFIRMED, false);
    await screen.findByText(/nothing confirms its answer/);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('the returns that hold the amount a refund needs', () => {
  it('links each by its number', async () => {
    api.get.mockResolvedValue({ data: { rmaNumber: 'RMA-7' } });
    const err = new ApiError(422, { error: { code: 'PAYMENT_REFUND_EXCEEDS_REMAINING', message: 'm', details: { unconfirmedKeys: ['r7'] } } } as never);
    expect(heldByReturns(new Error('x'))).toEqual([]);
    renderWithI18n(<MemoryRouter><HeldByUnconfirmedRefunds caseIds={heldByReturns(err)} /></MemoryRouter>, BUNDLE);
    expect((await screen.findByRole('link', { name: 'RMA-7' })).getAttribute('href')).toBe('/returns/r7');
  });
});
