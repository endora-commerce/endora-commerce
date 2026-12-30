import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiError, formatDate } from '@endora-commerce/admin-kit/lib';
import type { ConsumerWithdrawalMark } from '@endora-commerce/contracts';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import returnsEn from '../../../../packages/modules/returns/i18n/en.json';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/** Issue #3722 — an operator marks a return as a consumer's withdrawal, corrects the mark and undoes it. */

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), delete: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      get: (...args: unknown[]) => api.get(...args),
      put: (...args: unknown[]) => api.put(...args),
      delete: (...args: unknown[]) => api.delete(...args),
    },
  };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');

const text = (key: keyof typeof returnsEn): string => returnsEn[key];
const MARK: ConsumerWithdrawalMark = {
  receivedOn: '2026-12-03',
  reason: 'E-mail of 3 Dec',
  markedAt: '2026-12-05T10:00:00.000Z',
  by: 'Ada Nowak',
};
const PATH = '/api/v1/admin/returns/r1/consumer-withdrawal-mark';

const OPEN = {
  id: 'r1',
  rmaNumber: 'RMA-1',
  kind: 'return',
  orderId: '00000000-0000-4000-8000-000000000001',
  statusCode: 'authorized',
  statusLabel: 'Authorized',
  totalRefundAmount: 100,
  currency: 'PLN',
  submittedAt: '2026-12-04T10:00:00Z',
  salesChannelId: '00000000-0000-4000-8000-000000000001',
  customerAccountId: '00000000-0000-4000-8000-000000000002',
  organizationId: '00000000-0000-4000-8000-000000000003',
  returnDeliveryMethodId: null,
  appliedReturnCost: 0,
  returnCostBearer: 'customer',
  freeReturnEligible: false,
  resolutionType: null as string | null,
  rejectionReason: null,
  comments: [],
  correctiveInvoice: null,
  consumerWithdrawal: false,
  alternativeResolutionConsent: null,
  refundAccount: null,
  personalDataErasedAt: null as string | null,
  items: [],
};
const MARKED = {
  ...OPEN,
  consumerWithdrawal: true,
  withdrawalMark: MARK,
  buyerTaxId: 'PL5260250274',
  reimbursement: {
    state: 'awaiting_goods',
    dueAt: '2026-12-17T22:59:59.999Z',
    pastDue: false,
    receivedAt: '2026-12-02T23:00:00.000Z',
    receivedNote: null,
    goodsNotExpected: false, goodsStatement: null,
    excluded: null,
  },
};

let current: object;

async function render(rc: object, { permissions = ['returns:read', 'returns:write'], terminal = false } = {}) {
  cleanup();
  current = rc;
  api.get.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: current });
    if (path === '/api/v1/admin/returns/statuses') {
      return Promise.resolve({
        data: { statuses: [{ code: 'authorized', name: {}, defaultName: 'Authorized', isTerminal: terminal, weight: 1 }], transitions: [] },
      });
    }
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
    { ...passthroughBundle('core', ['returns.detail.actionFailed', 'common.dateInput.error.afterMax']), returns: returnsEn },
  );
  await waitFor(() => expect(screen.getByText(/RMA-1/)).toBeTruthy());
}

const button = (key: keyof typeof returnsEn) => screen.queryByRole('button', { name: text(key) });

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
});

describe('ReturnDetail — a return marked as a consumer withdrawal (#3722)', () => {
  it('asks for the day and the reason, then says that the return is marked', async () => {
    await render(OPEN);
    expect(screen.getByText(text('mark.description'))).toBeTruthy();
    await userEvent.click(button('mark.action')!);
    const dialog = within(await screen.findByRole('dialog'));
    const save = () => userEvent.click(dialog.getByRole('button', { name: text('mark.dialog.save') }));
    const day = dialog.getByLabelText(text('mark.dialog.day'));
    await save();
    expect(dialog.getByText(text('mark.dialog.dayMissing'))).toBeTruthy();
    expect(dialog.getByText(text('mark.dialog.reasonMissing'))).toBeTruthy();
    expect(document.activeElement).toBe(day);
    await userEvent.type(day, '2999-01-01');
    await userEvent.type(dialog.getByLabelText(text('mark.dialog.reason')), ' E-mail of 3 Dec ');
    await save();
    expect(dialog.getByText('common.dateInput.error.afterMax')).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();

    await userEvent.clear(day);
    await userEvent.type(day, '2020-01-01');
    // What only the server can judge is said in the operator's language.
    api.put.mockRejectedValueOnce(
      new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'server words', details: { code: 'received_before_order' } } } as never),
    );
    await save();
    expect(await dialog.findByText(text('mark.refused.received_before_order'))).toBeTruthy();

    await userEvent.clear(day);
    await userEvent.type(day, '2025-12-03');
    api.put.mockImplementation(() => {
      current = MARKED;
      return Promise.resolve({ data: current });
    });
    await save();
    expect(await screen.findByText(text('mark.markedInfo'))).toBeTruthy();
    expect(api.put).toHaveBeenLastCalledWith(PATH, { receivedOn: '2025-12-03', reason: 'E-mail of 3 Dec' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/Marked on .* by Ada Nowak\. The statement was received on .*3/)).toBeTruthy();
    expect(screen.getByText('E-mail of 3 Dec')).toBeTruthy();
  });

  it('shows the day once, with the mark, and says nothing about a personal account', async () => {
    await render(MARKED);
    expect(screen.getByText(text('reimbursement.title'))).toBeTruthy();
    expect(button('reimbursement.setReceived')).toBeNull();
    expect(button('reimbursement.exclude')).toBeTruthy();
    expect(screen.queryByText(/The withdrawal was received on/)).toBeNull();
    expect(screen.queryByText(/PL5260250274/)).toBeNull();
    await userEvent.click(button('mark.change')!);
    const dialog = within(await screen.findByRole('dialog'));
    expect((dialog.getByLabelText(text('mark.dialog.day')) as HTMLInputElement).value).toBe('12/03/2026');
    expect((dialog.getByLabelText(text('mark.dialog.reason')) as HTMLTextAreaElement).value).toBe('E-mail of 3 Dec');
  });

  it('asks before it undoes the mark', async () => {
    await render(MARKED);
    await userEvent.click(button('mark.undo')!);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(text('mark.undoDialog.intro'))).toBeTruthy();
    expect(api.delete).not.toHaveBeenCalled();
    api.delete.mockImplementation(() => {
      current = OPEN;
      return Promise.resolve({ data: current });
    });
    await userEvent.click(dialog.getByRole('button', { name: text('mark.undo') }));
    expect(await screen.findByText(text('mark.undoneInfo'))).toBeTruthy();
    expect(api.delete).toHaveBeenCalledWith(PATH);
    expect(button('mark.action')).toBeTruthy();
  });

  it('says which day counts once the customer’s data was erased, and that the day of filing does where it was lost (#3778)', async () => {
    const erased = { ...MARKED, personalDataErasedAt: '2026-12-06T10:00:00Z', withdrawalMark: { ...MARK, reason: null } };
    const day = (key: 'mark.receivedOn' | 'mark.receivedOnLost', of: string) => new RegExp(text(key).replace('{day}', formatDate(of, 'en')).replaceAll('.', '\\.'));
    await render(erased);
    expect(screen.getByText(day('mark.receivedOn', MARK.receivedOn!))).toBeTruthy();
    await render({ ...erased, withdrawalMark: { ...erased.withdrawalMark, receivedOn: null } });
    expect(screen.getByText(day('mark.receivedOnLost', OPEN.submittedAt))).toBeTruthy();
  });

  it('is not offered where it does not apply, nor to whoever may only read', async () => {
    for (const rc of [
      { ...OPEN, kind: 'complaint' },
      { ...OPEN, consumerWithdrawal: true },
      { ...OPEN, resolutionType: 'replacement' },
      { ...OPEN, personalDataErasedAt: '2026-12-06T10:00:00Z' },
    ]) {
      await render(rc);
      expect(button('mark.action')).toBeNull();
      expect(screen.queryByText(text('mark.description'))).toBeNull();
    }
    await render(OPEN, { terminal: true });
    expect(button('mark.action')).toBeNull();
    await render(MARKED, { permissions: ['returns:read'] });
    expect(screen.getByText('E-mail of 3 Dec')).toBeTruthy();
    expect(button('mark.change')).toBeNull();
    expect(button('mark.undo')).toBeNull();
  });
});
