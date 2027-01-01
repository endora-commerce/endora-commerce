import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import returnsEn from '../../../../packages/modules/returns/i18n/en.json';
import returnsPl from '../../../../packages/modules/returns/i18n/pl.json';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #905 — the case page says whether the acknowledgement of the
 * withdrawal went out and, when it did not, why as far as known. With `returns:write` the operator
 * sends it again; when it cannot go out, the screen offers its text to copy or print.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { ...actual.apiClient, get: (...args: unknown[]) => api.get(...args), post: (...args: unknown[]) => api.post(...args) },
  };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');

const text = (key: keyof typeof returnsEn): string => returnsEn[key];
const SEND = '/api/v1/admin/returns/r1/withdrawal-acknowledgement/send';
const TEXT = '/api/v1/admin/returns/r1/withdrawal-acknowledgement/text';
const LETTER = {
  language: 'pl-PL',
  subject: 'Otrzymaliśmy Twoje oświadczenie o odstąpieniu od umowy (zamówienie ORD-1)',
  text: 'Otrzymaliśmy Twoje oświadczenie o odstąpieniu od umowy\nTwoje oświadczenie o odstąpieniu od umowy otrzymaliśmy 1 gru 2026, 11:00 CET.',
};

const statement = (over: Record<string, unknown> = {}, delivery: Record<string, unknown> = {}) => ({
  id: '00000000-0000-4000-8000-000000000051',
  returnCaseId: 'r1',
  orderId: '00000000-0000-4000-8000-000000000001',
  channel: 'withdrawal_function',
  submittedAt: '2026-12-01T10:00:00.000Z',
  consumerName: 'Ewa Nowak',
  confirmationEmail: 'ewa@example.test',
  orderNumber: 'ORD-1',
  scope: 'whole_order',
  lines: [],
  notIncludedLines: [],
  withinStatutoryPeriod: true,
  periodEndsAt: null,
  acknowledgementSentAt: null,
  acknowledgementDelivery: {
    attempts: 6,
    lastAttemptAt: '2026-12-02T10:00:00.000Z',
    lastFailure: 'failed',
    hasAddress: true,
    addressErased: false,
    ...delivery,
  },
  ...over,
});

const withdrawal = (withdrawalStatement: object | null) => ({
  id: 'r1',
  rmaNumber: 'RMA-1',
  kind: 'return',
  orderId: '00000000-0000-4000-8000-000000000001',
  statusCode: 'new',
  statusLabel: 'New',
  totalRefundAmount: 100,
  currency: 'PLN',
  submittedAt: '2026-12-01T10:00:00Z',
  salesChannelId: '00000000-0000-4000-8000-000000000001',
  customerAccountId: '00000000-0000-4000-8000-000000000002',
  organizationId: '00000000-0000-4000-8000-000000000003',
  returnDeliveryMethodId: null,
  appliedReturnCost: 0,
  returnCostBearer: 'customer',
  freeReturnEligible: true,
  resolutionType: null,
  rejectionReason: null,
  comments: [],
  correctiveInvoice: null,
  consumerWithdrawal: true,
  items: [],
  withdrawalStatement,
});

let current: object;

function render(permissions = ['returns:read', 'returns:write']): void {
  api.get.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: current });
    if (path === '/api/v1/admin/returns/statuses') return Promise.resolve({ data: { statuses: [], transitions: [] } });
    if (path === '/api/v1/admin/returns/r1/refund-statement') return Promise.resolve({ data: null });
    if (path === TEXT) return Promise.resolve({ data: LETTER });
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
}

const writeText = vi.fn(async () => undefined);

beforeEach(() => {
  cleanup();
  api.get.mockReset();
  api.post.mockReset();
  writeText.mockClear();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ReturnDetail — the acknowledgement of a withdrawal (#905)', () => {
  it('says when it was sent, and offers nothing to do', async () => {
    current = withdrawal(statement({ acknowledgementSentAt: '2026-12-01T10:01:00.000Z' }, { attempts: 0, lastAttemptAt: null, lastFailure: null }));
    render();
    expect(await screen.findByText(text('detail.acknowledgement.title'))).toBeTruthy();
    expect(screen.getByText(/^Sent to the customer on /)).toBeTruthy();
    expect(screen.queryByRole('button', { name: text('detail.acknowledgement.send') })).toBeNull();
    expect(screen.queryByRole('button', { name: text('detail.acknowledgement.showText') })).toBeNull();
  });

  it('names the time zone of the times it gives, as the line that says when the withdrawal was received does', async () => {
    current = {
      ...withdrawal(statement({ acknowledgementSentAt: '2026-12-01T10:01:00.000Z' }, { attempts: 0, lastAttemptAt: null, lastFailure: null })),
      timeZone: 'Europe/Warsaw',
    };
    render();
    expect(await screen.findByText(/^Sent to the customer on Dec 1, 2026, 11:01.AM \(Europe\/Warsaw\)\.$/)).toBeTruthy();
  });

  it('says it is not sent, how often it was tried and why, and sends it again', async () => {
    current = withdrawal(statement());
    api.post.mockImplementation(() => {
      current = withdrawal(statement({ acknowledgementSentAt: '2026-12-03T10:00:00.000Z' }, { lastFailure: null }));
      return Promise.resolve({ data: { sent: true, reason: null } });
    });
    render();
    expect(await screen.findByText(text('detail.acknowledgement.notSent'))).toBeTruthy();
    expect(screen.getByText(/^Tried 6 times, the last on /)).toBeTruthy();
    expect(screen.getByText(text('detail.acknowledgement.failure.failed'))).toBeTruthy();
    expect(screen.getByText(text('detail.acknowledgement.retrying'))).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: text('detail.acknowledgement.send') }));
    expect(api.post).toHaveBeenCalledWith(SEND, {});
    expect(await screen.findByText(text('detail.acknowledgement.sentNow'))).toBeTruthy();
    expect(screen.getByText(/^Sent to the customer on /)).toBeTruthy();
  });

  it('when it still cannot go out, says why and offers the text to copy or print', async () => {
    current = withdrawal(statement());
    api.post.mockResolvedValue({ data: { sent: false, reason: 'no_transport' } });
    render();
    await userEvent.click(await screen.findByRole('button', { name: text('detail.acknowledgement.send') }));
    expect(await screen.findByText(new RegExp(text('detail.acknowledgement.failure.no_transport')))).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: text('detail.acknowledgement.showText') }));
    const area = (await screen.findByLabelText(text('detail.acknowledgement.textLabel'))) as HTMLTextAreaElement;
    expect(api.get).toHaveBeenCalledWith(TEXT);
    expect(area.readOnly).toBe(true);
    expect(area.value).toContain(LETTER.subject);
    expect(area.value).toContain('otrzymaliśmy 1 gru 2026, 11:00 CET');
    expect(area.lang).toBe('pl-PL');
    await userEvent.click(screen.getByRole('button', { name: text('detail.acknowledgement.copy') }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(area.value));
    expect(await screen.findByText(text('detail.acknowledgement.copied'))).toBeTruthy();
    expect(screen.getByRole('button', { name: text('detail.acknowledgement.print') })).toBeTruthy();
  });

  it('without an address offers the text, and no send', async () => {
    current = withdrawal(statement({ confirmationEmail: null, consumerName: null }, { hasAddress: false, addressErased: true, attempts: 0, lastAttemptAt: null, lastFailure: null }));
    render();
    expect(await screen.findByText(text('detail.acknowledgement.addressErased'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: text('detail.acknowledgement.send') })).toBeNull();
    expect(screen.queryByText(text('detail.acknowledgement.retrying'))).toBeNull();
    expect(screen.getByRole('button', { name: text('detail.acknowledgement.showText') })).toBeTruthy();
  });

  it('shows it without the send to an administrator who may only read', async () => {
    current = withdrawal(statement());
    render(['returns:read']);
    expect(await screen.findByText(text('detail.acknowledgement.notSent'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: text('detail.acknowledgement.send') })).toBeNull();
    expect(screen.getByRole('button', { name: text('detail.acknowledgement.showText') })).toBeTruthy();
  });

  it('shows nothing on a case without a statement', async () => {
    current = withdrawal(null);
    render();
    await waitFor(() => expect(screen.getByText(/RMA-1/)).toBeTruthy());
    expect(screen.queryByText(text('detail.acknowledgement.title'))).toBeNull();
  });

  it('has every one of its strings in Polish too', () => {
    const keys = Object.keys(returnsEn).filter((key) => key.startsWith('detail.acknowledgement.'));
    expect(keys.length).toBeGreaterThan(10);
    expect(keys.filter((key) => !(key in returnsPl))).toEqual([]);
  });
});
