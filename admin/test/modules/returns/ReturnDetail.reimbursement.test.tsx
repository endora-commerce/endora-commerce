import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReturnReimbursementDetail } from '@endora-commerce/contracts';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import returnsEn from '../../../../packages/modules/returns/i18n/en.json';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/** Issue #905 — the deadline to reimburse a consumer's withdrawal, at the top of the case until it is met. */

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { ...actual.apiClient, get: (...args: unknown[]) => api.get(...args), put: (...args: unknown[]) => api.put(...args) },
  };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');

const text = (key: keyof typeof returnsEn): string => returnsEn[key];
const DEADLINE: ReturnReimbursementDetail = {
  state: 'on_track',
  dueAt: '2026-12-15T22:59:59.999Z',
  pastDue: false,
  receivedAt: '2026-12-01T10:00:00.000Z',
  receivedNote: null,
  goodsNotExpected: false,
  goodsStatement: null,
  excluded: null,
};

const withDeadline = (reimbursement?: Partial<ReturnReimbursementDetail>) => ({
  id: 'r1',
  rmaNumber: 'RMA-1',
  kind: 'return',
  orderId: '00000000-0000-4000-8000-000000000001',
  statusCode: 'resolved',
  statusLabel: 'Resolved',
  totalRefundAmount: 100,
  currency: 'PLN',
  submittedAt: '2026-12-01T10:00:00Z',
  salesChannelId: '00000000-0000-4000-8000-000000000001',
  customerAccountId: '00000000-0000-4000-8000-000000000002',
  organizationId: '00000000-0000-4000-8000-000000000003',
  returnDeliveryMethodId: null,
  appliedReturnCost: 0,
  returnCostBearer: 'customer',
  freeReturnEligible: false,
  resolutionType: 'replacement',
  rejectionReason: null,
  comments: [],
  correctiveInvoice: null,
  items: [],
  ...(reimbursement ? { reimbursement: { ...DEADLINE, ...reimbursement } } : {}),
});

let current: object;

async function render(reimbursement?: Partial<ReturnReimbursementDetail>, permissions = ['returns:read', 'returns:write']) {
  current = withDeadline(reimbursement);
  api.get.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: current });
    if (path === '/api/v1/admin/returns/statuses') return Promise.resolve({ data: { statuses: [], transitions: [] } });
    if (path === '/api/v1/admin/returns/r1/refund-statement') return Promise.resolve({ data: null });
    return Promise.resolve({ data: [] });
  });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/returns/r1']}>
        <Routes>
          <Route path="/returns/:id" element={<ReturnDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions }), presence: modulePresence({ present: ['returns'] }) },
    ),
    { ...passthroughBundle('core', ['returns.detail.actionFailed']), returns: returnsEn },
  );
  await waitFor(() => expect(screen.getByText(/RMA-1/)).toBeTruthy());
}

/** What the server answers from now on. */
const answers = (reimbursement: Partial<ReturnReimbursementDetail>) =>
  api.put.mockImplementation(() => {
    current = withDeadline(reimbursement);
    return Promise.resolve({ data: current });
  });

beforeEach(() => {
  cleanup();
  api.get.mockReset();
  api.put.mockReset();
});

describe('ReturnDetail — the refund deadline of a consumer withdrawal (#905)', () => {
  it('says that nothing is owed while no payment is recorded, and offers nothing to do about a deadline', async () => {
    await render({ state: null, nothingOwed: true });
    const said = await screen.findByText(/No payment is recorded for this order, so no refund is due now/);
    const card = said.closest<HTMLElement>('[data-reimbursement-card]')!;
    expect(within(card).queryByRole('button')).toBeNull();
    expect(within(card).queryByRole('alert')).toBeNull();
  });

  it('says by when, and what it waits for', async () => {
    await render({ state: 'awaiting_goods' });
    expect(screen.getByText(/The consumer has to be refunded by .*You may withhold the refund/)).toBeTruthy();
    cleanup();
    await render({ state: 'payout_pending', pastDue: true });
    expect(screen.getByText(/The consumer had to be refunded by .*mark the refund as paid out/)).toBeTruthy();
  });

  it('says that no goods are expected, while the refund is to be made', async () => {
    for (const state of ['on_track', 'due_soon', 'overdue'] as const) {
      await render({ state, goodsNotExpected: true });
      expect(screen.getByText(text('reimbursement.note.goodsNotExpected'))).toBeTruthy();
      cleanup();
    }
    await render({ state: 'payout_pending', goodsNotExpected: true });
    expect(screen.queryByText(text('reimbursement.note.goodsNotExpected'))).toBeNull();
  });

  it('reads well without the reason, once it was erased', async () => {
    await render({ state: null, excluded: { at: '2026-12-02T10:00:00.000Z', reason: '', by: 'Ada Nowak' } });
    const line = screen.getByText(/Ada Nowak took the case out/);
    // No empty paragraph where the reason stood.
    expect(line.parentElement!.querySelector('p.whitespace-pre-line')).toBeNull();
    expect(screen.getByRole('button', { name: text('reimbursement.putBack') })).toBeTruthy();
  });

  it('is gone once the consumer is reimbursed, and on a case without one', async () => {
    await render({ state: 'reimbursed' });
    expect(screen.queryByText(text('reimbursement.title'))).toBeNull();
    cleanup();
    await render();
    expect(screen.queryByText(text('reimbursement.title'))).toBeNull();
  });

  it('asks how an earlier withdrawal was received before saving its date', async () => {
    await render({});
    await userEvent.click(screen.getByRole('button', { name: text('reimbursement.setReceived') }));
    const dialog = within(await screen.findByRole('dialog'));
    const date = dialog.getByLabelText(text('reimbursement.dialog.received.date'));
    await userEvent.clear(date);
    await userEvent.type(date, '2026-12-24T10:00');
    await userEvent.click(dialog.getByRole('button', { name: text('reimbursement.dialog.received.save') }));
    expect(dialog.getByText(text('reimbursement.dialog.received.dateError'))).toBeTruthy();

    await userEvent.clear(date);
    await userEvent.type(date, '2026-11-20T10:00');
    await userEvent.click(dialog.getByRole('button', { name: text('reimbursement.dialog.received.save') }));
    expect(dialog.getByText(text('reimbursement.dialog.received.noteError'))).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();

    answers({ receivedNote: 'E-mail' });
    await userEvent.type(dialog.getByLabelText(text('reimbursement.dialog.received.note')), 'E-mail');
    await userEvent.click(dialog.getByRole('button', { name: text('reimbursement.dialog.received.save') }));
    expect(api.put).toHaveBeenLastCalledWith('/api/v1/admin/returns/r1/withdrawal-received-at', {
      receivedAt: new Date('2026-11-20T10:00').toISOString(),
      note: 'E-mail',
    });
    expect(await screen.findByText(text('reimbursement.receivedInfo'))).toBeTruthy();
  });

  it('takes the case out with a reason, shows it, and puts the case back', async () => {
    await render({});
    await userEvent.click(screen.getByRole('button', { name: text('reimbursement.exclude') }));
    const dialog = within(await screen.findByRole('dialog'));
    answers({ state: null, excluded: { at: '2026-12-02T10:00:00.000Z', reason: 'Company purchase', by: 'Ada Nowak' } });
    await userEvent.type(dialog.getByLabelText(text('reimbursement.dialog.exclude.note')), 'Company purchase');
    await userEvent.click(dialog.getByRole('button', { name: text('reimbursement.dialog.exclude.save') }));
    expect(api.put).toHaveBeenLastCalledWith('/api/v1/admin/returns/r1/reimbursement-exclusion', { reason: 'Company purchase' });
    expect(await screen.findByText('Company purchase')).toBeTruthy();
    expect(screen.getByText(/Ada Nowak took the case out/)).toBeTruthy();

    answers({});
    await userEvent.click(screen.getByRole('button', { name: text('reimbursement.putBack') }));
    expect(api.put).toHaveBeenLastCalledWith('/api/v1/admin/returns/r1/reimbursement-exclusion', { reason: null });
    expect(await screen.findByText(text('reimbursement.putBackInfo'))).toBeTruthy();
  });

  it('says that no goods come back with a reason, after a warning when the deadline has passed, and takes it back', async () => {
    const open = async () => {
      await userEvent.click(screen.getByRole('button', { name: text('reimbursement.noGoods') }));
      return within(await screen.findByRole('dialog'));
    };
    await render({ state: 'awaiting_goods', dueAt: '2999-12-15T22:59:59.999Z' });
    expect((await open()).queryByText(/becomes overdue/)).toBeNull();
    cleanup();

    await render({ state: 'awaiting_goods', dueAt: '2020-12-15T22:59:59.999Z', pastDue: true });
    const dialog = await open();
    expect(dialog.getByText(/The deadline passed on .* becomes overdue as soon as you save/)).toBeTruthy();
    await userEvent.click(dialog.getByRole('button', { name: text('reimbursement.dialog.noGoods.save') }));
    expect(dialog.getByText(text('reimbursement.dialog.noGoods.noteError'))).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();

    const said = { at: '2026-12-20T10:00:00.000Z', notExpected: true, reason: 'Out of stock', by: 'Ada Nowak' };
    answers({ state: 'overdue', pastDue: true, goodsNotExpected: true, goodsStatement: said });
    await userEvent.type(dialog.getByLabelText(text('reimbursement.dialog.noGoods.note')), 'Out of stock');
    await userEvent.click(dialog.getByRole('button', { name: text('reimbursement.dialog.noGoods.save') }));
    expect(api.put).toHaveBeenLastCalledWith('/api/v1/admin/returns/r1/goods-not-expected', { reason: 'Out of stock' });
    expect(await screen.findByText(/Ada Nowak stated on .* that no goods are coming back/)).toBeTruthy();
    expect(screen.getByText('Out of stock')).toBeTruthy();
    // The shop's own guess is not shown beside what was said.
    expect(screen.queryByText(text('reimbursement.note.goodsNotExpected'))).toBeNull();

    answers({ state: 'awaiting_goods', goodsStatement: { ...said, notExpected: false, reason: '' } });
    await userEvent.click(screen.getByRole('button', { name: text('reimbursement.goodsCome') }));
    expect(api.put).toHaveBeenLastCalledWith('/api/v1/admin/returns/r1/goods-not-expected', { reason: null });
    expect(await screen.findByText(/Ada Nowak stated on .* that goods are coming back/)).toBeTruthy();
  });

  it('no longer shows that no goods come back once they did', async () => {
    await render({
      state: 'on_track',
      goodsStatement: { at: '2026-12-20T10:00:00.000Z', notExpected: true, reason: 'Out of stock', by: null },
    });
    expect(screen.queryByText('Out of stock')).toBeNull();
    expect(screen.queryByRole('button', { name: text('reimbursement.noGoods') })).toBeNull();
  });

  it('offers nothing to state to an administrator who may only read', async () => {
    await render({}, ['returns:read']);
    expect(screen.getByText(text('reimbursement.title'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: text('reimbursement.exclude') })).toBeNull();
  });
});

describe('ReturnDetail — a difference a late payment left owed (#3887)', () => {
  it('says what is owed and from which payment the days count, and offers no earlier date received', async () => {
    await render({ state: 'overdue', pastDue: true, differenceOwed: 60, differencePaidAt: '2026-12-02T10:00:00.000Z' });
    const said = await screen.findByText(/^A payment was received on Dec 2, 2026.* after the return lowered the amount to pay\. PLN.60\.00 is owed to the consumer\.$/);
    const card = said.closest<HTMLElement>('[data-reimbursement-card]')!;
    expect(within(card).getByText(/The consumer had to be refunded by/)).toBeTruthy();
    expect(within(card).queryByRole('button', { name: text('reimbursement.setReceived') })).toBeNull();
    expect(within(card).getByRole('button', { name: text('reimbursement.exclude') })).toBeTruthy();
  });
});
