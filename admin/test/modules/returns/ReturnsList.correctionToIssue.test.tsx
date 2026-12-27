import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { installOffsetParentShim } from '../../helpers/layout-shim';
import en from '../../../../packages/modules/_i18n/i18n/en.json';
import returnsEn from '../../../../packages/modules/returns/i18n/en.json';

/**
 * Issue #3412 — a settled case whose corrective invoice is still to be issued is marked
 * on the list and found by a filter, which the command palette opens the list on.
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
};
const TO_ISSUE = { ...ROW, id: 'bbbbbbbb-0000-4000-8000-000000000002', reference: '#BBBBBBBB', statusCode: 'resolved', correctionToIssue: true };

const BUNDLE = { core: en as Record<string, string>, returns: returnsEn as Record<string, string> };

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.get.mockImplementation(async (path: string) => {
    if (path.startsWith('/api/v1/admin/returns/statuses')) return { data: { statuses: [], transitions: [] } };
    if (path.startsWith('/api/v1/admin/returns/list-views')) return { data: [] };
    if (path.startsWith(LIST)) return { data: { rows: [ROW, TO_ISSUE], total: 2, counts: {} } };
    return { data: [] };
  });
});
afterEach(() => vi.restoreAllMocks());

async function renderList(path = '/returns') {
  const user = userEvent.setup();
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <ReturnsList />
        <Link to="/returns?correction=to_issue">palette</Link>
      </MemoryRouter>,
      // The kit pager reads the admin's remembered page size, inside the session (issue #1500).
      { session: adminSession({ permissions: ['*'] }) },
    ),
    BUNDLE,
  );
  await screen.findAllByRole('link', { name: '#AAAAAAAA' });
  return user;
}

const listRequests = () =>
  api.get.mock.calls
    .map(([path]) => path)
    .filter((path): path is string => typeof path === 'string' && path.startsWith(LIST))
    .map((path) => new URLSearchParams(path.slice(path.indexOf('?') + 1)));

const label = returnsEn['list.correctionToIssue'];
const filter = () => screen.getByRole<HTMLSelectElement>('combobox', { name: returnsEn['list.filter.correction'] });

describe('ReturnsList — corrective invoices to issue (#3412)', () => {
  it('marks only the rows whose correction is to be issued', async () => {
    await renderList();
    const row = (reference: string) => within(screen.getAllByRole('link', { name: reference })[0]!.closest('tr')!);
    expect(row('#BBBBBBBB').getByText(label)).toBeInTheDocument();
    expect(row('#AAAAAAAA').queryByText(label)).toBeNull();
  });

  it('asks the list for them, and for all again once the filter is removed', async () => {
    const user = await renderList();
    expect(listRequests().at(-1)!.has('correction')).toBe(false);
    await user.selectOptions(filter(), 'to_issue');
    await waitFor(() => expect(listRequests().at(-1)!.get('correction')).toBe('to_issue'));
    expect(listRequests().at(-1)!.get('sort')).toBe('submittedAt:asc');
    await user.selectOptions(filter(), '');
    await waitFor(() => expect(listRequests().at(-1)!.has('correction')).toBe(false));
    expect(listRequests().at(-1)!.get('sort')).toBe('submittedAt:desc');
  });

  it('opens on the filter from the palette, asking for nothing else first', async () => {
    await renderList('/returns?correction=to_issue');
    expect(filter().value).toBe('to_issue');
    expect(listRequests().every((p) => p.get('correction') === 'to_issue' && p.get('sort') === 'submittedAt:asc')).toBe(true);
  });

  it('takes the palette entry while the list is open, dropping the other filters', async () => {
    const user = await renderList();
    await user.selectOptions(screen.getByRole('combobox', { name: returnsEn['list.filter.origin'] }), 'guest');
    await user.click(screen.getByRole('link', { name: 'palette' }));
    await waitFor(() => expect(listRequests().at(-1)!.get('correction')).toBe('to_issue'));
    expect(listRequests().at(-1)!.has('origin')).toBe(false);
    // Removed by hand, it does not come back.
    await user.selectOptions(filter(), '');
    await waitFor(() => expect(listRequests().at(-1)!.has('correction')).toBe(false));
  });
});
