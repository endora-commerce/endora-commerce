import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { installOffsetParentShim } from '../../helpers/layout-shim';
import { withViewportWidth } from '../../helpers/with-viewport-width';
import en from '../../../../packages/modules/_i18n/i18n/en.json';
import returnsEn from '../../../../packages/modules/returns/i18n/en.json';

/**
 * Issue #905 — by when a consumer's withdrawal has to be reimbursed: a column of the list, and
 * a filter by where it stands, which the command palette opens the list on.
 */

installOffsetParentShim();

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => api.get(...args),
      post: (...args: unknown[]) => api.post(...args),
      put: (...args: unknown[]) => api.put(...args),
      patch: (...args: unknown[]) => api.patch(...args),
      delete: (...args: unknown[]) => api.delete(...args),
    },
  };
});

const { ReturnsList } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnsList');

const LIST = '/api/v1/admin/returns?';
const ROW = {
  id: 'aaaaaaaa-0000-4000-8000-000000000001',
  rmaNumber: null,
  reference: '#AAAAAAAA',
  kind: 'complaint',
  orderId: null,
  offPlatform: true,
  guest: true,
  productLabel: 'Drill X200',
  lineCount: 1,
  purchaseDate: '2026-10-01',
  statusCode: 'new',
  statusLabel: 'New',
  totalRefundAmount: 0,
  currency: 'PLN',
  submittedAt: '2026-11-01T10:00:00Z',
  customerAccountId: null,
  customerName: 'Gość Kowalski',
  organizationName: null,
  authorizedBy: null,
  timeZone: 'Europe/Warsaw',
};
const OVERDUE = {
  ...ROW,
  id: 'bbbbbbbb-0000-4000-8000-000000000002',
  reference: '#BBBBBBBB',
  reimbursement: { state: 'overdue', dueAt: '2026-11-15T22:59:59.999Z', pastDue: true },
  timeZone: 'Europe/Warsaw',
};

let noneReturnable = false;
let rows: unknown[] = [];

const BUNDLE = { core: en as Record<string, string>, returns: returnsEn as Record<string, string> };

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  noneReturnable = false;
  rows = [ROW, OVERDUE];
  api.get.mockImplementation(async (path: string) => {
    if (path.startsWith('/api/v1/admin/returns/statuses')) return { data: { statuses: [], transitions: [] } };
    if (path.startsWith('/api/v1/admin/returns/list-views')) return { data: [] };
    if (path.startsWith(LIST)) return { data: { rows, total: rows.length, counts: {} } };
    if (path === '/api/v1/admin/returns/withdrawal-readiness') return { data: { returnableProductsMissing: noneReturnable } };
    return { data: [] };
  });
});
afterEach(() => vi.restoreAllMocks());

async function renderList(path = '/returns', permissions = ['*']) {
  const user = userEvent.setup();
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <ReturnsList />
        <Link to="/returns?reimbursement=overdue,due_soon">palette</Link>
      </MemoryRouter>,
      // The kit pager reads the admin's remembered page size, inside the session (issue #1500).
      { session: adminSession({ permissions }) },
    ),
    BUNDLE,
  );
  if (rows.length > 0) await screen.findAllByRole('link', { name: '#AAAAAAAA' });
  else await screen.findByText(returnsEn['list.emptyTitle']);
  return user;
}

const listRequests = () =>
  api.get.mock.calls
    .map(([path]) => path)
    .filter((path): path is string => typeof path === 'string' && path.startsWith(LIST))
    .map((path) => new URLSearchParams(path.slice(path.indexOf('?') + 1)));

const states = () => listRequests().at(-1)!.get('reimbursement');
const sort = () => listRequests().at(-1)!.get('sort');
const filter = () => screen.getByRole('button', { name: new RegExp(returnsEn['list.reimbursement']) });

describe('ReturnsList — the refund deadline of a consumer withdrawal (#905)', () => {
  it('shows where a withdrawal stands, and nothing on the other cases', async () => {
    await renderList();
    const row = (reference: string) => within(screen.getAllByRole('link', { name: reference })[0]!.closest('tr')!);
    expect(row('#BBBBBBBB').getByText(returnsEn['reimbursement.state.overdue'])).toBeInTheDocument();
    expect(row('#BBBBBBBB').getByText(/^Nov 15, 2026, 11:59.PM \(Europe\/Warsaw\)$/)).toBeInTheDocument();
    expect(row('#AAAAAAAA').queryByText(returnsEn['reimbursement.state.overdue'])).toBeNull();
  });

  it('gives the time a case was submitted in the shop’s time zone, and names it (#905)', async () => {
    await renderList();
    const row = within(screen.getAllByRole('link', { name: '#AAAAAAAA' })[0]!.closest('tr')!);
    expect(row.getByText(/^Nov 1, 2026, 11:00.AM \(Europe\/Warsaw\)$/)).toBeInTheDocument();
  });

  it('shows it on the cards of a phone too', async () => {
    withViewportWidth(390);
    await renderList();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText(returnsEn['reimbursement.state.overdue'])).toBeInTheDocument();
  });

  it('gives the submission time on the cards in the shop’s time zone, as the case page does (#3869)', async () => {
    withViewportWidth(390);
    await renderList();
    expect(screen.queryByRole('table')).toBeNull();
    // One time on each of the two cards.
    expect(screen.getAllByText(/Nov 1, 2026, 11:00.AM \(Europe\/Warsaw\)$/)).toHaveLength(2);
  });

  it('leaves it off the cards of a page without a withdrawal', async () => {
    api.get.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/v1/admin/returns/statuses')) return { data: { statuses: [], transitions: [] } };
      if (path.startsWith(LIST)) return { data: { rows: [ROW], total: 1, counts: {} } };
      return { data: [] };
    });
    withViewportWidth(390);
    await renderList();
    expect(screen.queryByText(`${returnsEn['list.reimbursement']}:`)).toBeNull();
  });

  it('filters by the state, the earliest date first, and goes back to the newest case without it', async () => {
    const user = await renderList();
    expect(screen.queryByRole('option', { name: returnsEn['list.sort.reimbursementDueAsc'] })).toBeNull();
    await user.click(filter());
    await user.click(await screen.findByRole('checkbox', { name: returnsEn['reimbursement.state.payout_pending'] }));
    await waitFor(() => expect(states()).toBe('payout_pending'));
    expect(sort()).toBe('reimbursementDueAt:asc');
    expect(screen.getByRole('option', { name: returnsEn['list.sort.reimbursementDueAsc'], hidden: true })).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: returnsEn['reimbursement.state.payout_pending'] }));
    await waitFor(() => expect(states()).toBeNull());
    expect(sort()).toBe('submittedAt:desc');
  });

  it('opens on the filter from the palette, asking for nothing else first, and drops what it does not know', async () => {
    await renderList('/returns?reimbursement=due_soon,overdue,late');
    expect(listRequests().every((p) => p.get('reimbursement') === 'overdue,due_soon' && p.get('sort') === 'reimbursementDueAt:asc')).toBe(true);
  });

  it('takes the palette entry while the list is open, dropping the other filters', async () => {
    const user = await renderList();
    await user.selectOptions(screen.getByRole('combobox', { name: returnsEn['list.filter.correction'] }), 'to_issue');
    await user.click(screen.getByRole('link', { name: 'palette' }));
    await waitFor(() => expect(states()).toBe('overdue,due_soon'));
    expect(listRequests().at(-1)!.has('correction')).toBe(false);
  });
});

describe('ReturnsList — no product is marked as returnable (#905)', () => {
  const warning = () => screen.queryByText(new RegExp('^No product is marked as returnable'));
  const link = () => screen.queryByRole('link', { name: returnsEn['readiness.openProducts'] });

  it('warns on the empty list, and leads to the products', async () => {
    [noneReturnable, rows] = [true, []];
    await renderList();
    await waitFor(() => expect(warning()).toBeInTheDocument());
    expect(link()).toHaveAttribute('href', '/products');
  });

  it('gives no link to somebody who may not open the products', async () => {
    [noneReturnable, rows] = [true, []];
    await renderList('/returns', ['returns:read']);
    await waitFor(() => expect(warning()).toBeInTheDocument());
    expect(link()).toBeNull();
  });

  it.each([
    ['a product is marked', false, []],
    ['the list has a case', true, [ROW]],
  ])('says nothing when %s', async (_what, none, shown) => {
    [noneReturnable, rows] = [none, shown];
    await renderList();
    expect(warning()).toBeNull();
  });
});

describe('ReturnsList — a difference a late payment left owed (#3887)', () => {
  it('names the difference as the amount of the row, not what the settlement lowered', async () => {
    const late = {
      ...OVERDUE,
      id: 'cccccccc-0000-4000-8000-000000000003',
      reference: '#CCCCCCCC',
      kind: 'return',
      orderId: '00000000-0000-4000-8000-000000000009',
      offPlatform: false,
      guest: false,
      resolutionType: 'refund',
      totalRefundAmount: 100,
      refundLowered: { amount: 100, what: 'amount_due', givenBack: 0 },
      reimbursement: { state: 'overdue', dueAt: '2026-11-15T22:59:59.999Z', pastDue: true, differenceOwed: 60 },
    };
    rows = [ROW, late];
    await renderList();
    const row = within(screen.getAllByRole('link', { name: '#CCCCCCCC' })[0]!.closest('tr')!);
    expect(row.getByText(/^PLN.60\.00 owed after a late payment$/)).toBeInTheDocument();
    expect(row.queryByText(/Nothing paid out/)).toBeNull();
    expect(row.getByText(returnsEn['reimbursement.state.overdue'])).toBeInTheDocument();
  });
});
