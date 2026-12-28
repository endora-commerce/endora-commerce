import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { SavedListView } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { installOffsetParentShim } from '../../helpers/layout-shim';
import core from '../../../../packages/modules/_i18n/i18n/en.json';
import own from '../../../../packages/modules/quote_requests/i18n/en.json';

/**
 * The quote request list keeps who made a quote apart from where it stands: the Status column
 * shows one status, the Origin column says whether an operator created the quote or the customer
 * asked for it, and the list filters by it (`source=admin|customer`), stores the filter in a saved
 * view and empties it with *Clear filters*. A view saved before the column existed keeps its own
 * columns. The bundles are the shipped English ones.
 */

const LIST = '/api/v1/admin/quote-requests?';
const VIEWS_ENDPOINT = '/api/v1/admin/quote-requests/list-views';

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    useAuth: () => ({ me: { role: { code: 'platform_admin' } }, hasPermission: () => true }),
    apiClient: {
      get: (...args: unknown[]) => api.get(...args),
      post: (...args: unknown[]) => api.post(...args),
      put: (...args: unknown[]) => api.put(...args),
      patch: (...args: unknown[]) => api.patch(...args),
      delete: (...args: unknown[]) => api.delete(...args),
    },
  };
});

installOffsetParentShim();

const { RfqList } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqList');

const OWN = own as Record<string, string>;
const CORE = core as Record<string, string>;

function row(n: number, rest: Record<string, unknown>) {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    businessId: `RFQ-${n}`,
    organizationId: '00000000-0000-4000-8000-0000000000a1',
    organizationName: 'Acme',
    customerAccountId: '00000000-0000-4000-8000-0000000000c1',
    customerDisplayName: 'Buyer',
    status: 'Pending',
    awaitingCustomerRevisionAcceptance: false,
    sharedWithCustomer: true,
    lineCount: 1,
    currency: 'PLN',
    submittedAt: null,
    expiresAt: null,
    updatedAt: `2026-11-${String(n).padStart(2, '0')}T12:00:00Z`,
    version: 1,
    ...rest,
  };
}

const ROWS = [
  // What QA saw as two badges: an operator's shared quote awaiting the customer.
  row(3, { status: 'Created from admin', awaitingCustomerRevisionAcceptance: true, source: 'admin' }),
  row(2, { status: 'Pending', source: 'customer' }),
  // A reply without the key (one that predates it) names no origin.
  row(1, { status: 'Approved' }),
];

function view(id: string, name: string, rest: Partial<SavedListView>): SavedListView {
  return {
    id,
    name,
    shared: false,
    ownerAdminUserId: '00000000-0000-4000-8000-0000000000b1',
    ownedByCaller: true,
    canModify: true,
    filters: {},
    ...rest,
  };
}

const ADMIN_VIEW = view('11111111-1111-4111-8111-111111111111', 'Created by us', { filters: { scope: 'all', source: 'admin' } });
const PLAIN_VIEW = view('22222222-2222-4222-8222-222222222222', 'Plain', { filters: { scope: 'all' } });
const ODD_VIEW = view('33333333-3333-4333-8333-333333333333', 'Odd', { filters: { scope: 'all', source: 'crm_opportunity' } });
/** Saved before the Origin column existed: its columns name no `source`. */
const OLD_COLUMNS_VIEW = view('44444444-4444-4444-8444-444444444444', 'Old columns', {
  filters: { scope: 'all' },
  visibleColumns: ['rfq', 'status', 'total'],
});

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.get.mockImplementation(async (path: string) => {
    if (path.startsWith(VIEWS_ENDPOINT)) return { data: [ADMIN_VIEW, PLAIN_VIEW, ODD_VIEW, OLD_COLUMNS_VIEW] };
    if (path.startsWith(LIST)) return { data: ROWS, pagination: { page: 1, pageSize: 25, total: ROWS.length } };
    return { data: [] };
  });
  api.post.mockImplementation(async (_path: string, body: Record<string, unknown>) => ({
    data: view('55555555-5555-4555-8555-555555555555', String(body['name']), {}),
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function renderList(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/quote-requests']}>
        <RfqList />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }) },
    ),
    { core: CORE, quote_requests: OWN },
  );
  await screen.findByText('#RFQ-3');
  await screen.findByRole('option', { name: ADMIN_VIEW.name });
  return user;
}

function sourceSelect(): HTMLSelectElement {
  return screen.getByRole('combobox', { name: OWN['list.source.label']! }) as HTMLSelectElement;
}

function lastListRequest(): URLSearchParams {
  const paths = api.get.mock.calls
    .map(([path]) => path)
    .filter((path): path is string => typeof path === 'string' && path.startsWith(LIST));
  const last = paths[paths.length - 1];
  if (last === undefined) throw new Error('no list request');
  return new URLSearchParams(last.slice(LIST.length));
}

function headers(): string[] {
  return within(screen.getByRole('table'))
    .getAllByRole('columnheader')
    .map((header) => header.textContent?.trim() ?? '');
}

/** The text of a row's cell under the given column header. */
function cellText(number: string, header: string): string {
  const column = headers().indexOf(header);
  if (column < 0) throw new Error(`no column ${header}`);
  const tableRow = screen.getAllByRole('link', { name: `#${number}` })[0]?.closest('tr');
  if (!tableRow) throw new Error(`no row for ${number}`);
  return within(tableRow).getAllByRole('cell')[column]?.textContent?.trim() ?? '';
}

describe('RfqList — one status, and the origin in a column of its own', () => {
  it('shows one status per row and names each origin in its own column', async () => {
    await renderList();
    const status = CORE['rfq.list.column.status']!;
    const origin = OWN['list.column.source']!;

    expect(cellText('RFQ-3', status)).toBe(CORE['rfq.list.badge.awaitingCustomer']);
    expect(cellText('RFQ-3', origin)).toBe(OWN['list.source.admin']);
    expect(cellText('RFQ-2', status)).toBe(CORE['rfq.status.pending']);
    expect(cellText('RFQ-2', origin)).toBe(OWN['list.source.customer']);
    expect(cellText('RFQ-1', status)).toBe(CORE['rfq.status.approved']);
    expect(cellText('RFQ-1', origin)).toBe('—');
  });

  it('offers both origins and asks for both by default', async () => {
    await renderList();
    expect(within(sourceSelect()).getAllByRole('option').map((o) => o.textContent)).toEqual([
      OWN['list.source.all'],
      OWN['list.source.admin'],
      OWN['list.source.customer'],
    ]);
    expect(lastListRequest().has('source')).toBe(false);
  });

  it('sends the chosen origin from the first page, as a removable filter', async () => {
    const user = await renderList();
    await user.selectOptions(sourceSelect(), 'customer');

    await waitFor(() => expect(lastListRequest().get('source')).toBe('customer'));
    expect(lastListRequest().get('page')).toBe('1');
    const chip = `${OWN['list.source.label']}: ${OWN['list.source.customer']}`;
    await user.click(screen.getByRole('button', { name: CORE['common.listToolbar.removeFilter']!.replace('{label}', chip) }));

    await waitFor(() => expect(lastListRequest().has('source')).toBe(false));
    expect(sourceSelect().value).toBe('');
  });

  it('Clear filters empties it', async () => {
    const user = await renderList();
    await user.selectOptions(sourceSelect(), 'admin');
    await waitFor(() => expect(lastListRequest().get('source')).toBe('admin'));

    await user.click(screen.getAllByRole('button', { name: CORE['common.listToolbar.clearAll']! })[0]!);
    await waitFor(() => expect(lastListRequest().has('source')).toBe(false));
    expect(sourceSelect().value).toBe('');
  });

  it('is stored in a saved view', async () => {
    const user = await renderList();
    await user.selectOptions(sourceSelect(), 'admin');

    await user.click(screen.getByRole('button', { name: 'Save view' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save view' });
    await user.type(within(dialog).getByLabelText('Name'), 'Ours{Enter}');
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    const body = api.post.mock.calls.find(([path]) => path === VIEWS_ENDPOINT)?.[1] as Record<string, unknown>;
    expect(body['filters']).toMatchObject({ source: 'admin' });
    expect(body['visibleColumns']).toContain('source');
  });

  it('is restored by a saved view, and cleared by one that has none or one the list does not know', async () => {
    const user = await renderList();
    const views = screen.getByRole('combobox', { name: 'Saved views' });

    await user.selectOptions(views, ADMIN_VIEW.id);
    await waitFor(() => expect(lastListRequest().get('source')).toBe('admin'));
    expect(sourceSelect().value).toBe('admin');

    await user.selectOptions(views, PLAIN_VIEW.id);
    await waitFor(() => expect(lastListRequest().has('source')).toBe(false));
    expect(sourceSelect().value).toBe('');

    await user.selectOptions(views, ADMIN_VIEW.id);
    await waitFor(() => expect(lastListRequest().get('source')).toBe('admin'));
    await user.selectOptions(views, ODD_VIEW.id);
    await waitFor(() => expect(lastListRequest().has('source')).toBe(false));
  });

  it('loads a view saved before the Origin column with the columns it was saved with', async () => {
    const user = await renderList();
    expect(headers()).toContain(OWN['list.column.source']);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Saved views' }), OLD_COLUMNS_VIEW.id);

    await waitFor(() => expect(headers()).not.toContain(OWN['list.column.source']));
    expect(headers().slice(0, 3)).toEqual([
      CORE['rfq.list.column.rfq'],
      CORE['rfq.list.column.status'],
      CORE['rfq.list.column.total'],
    ]);
  });
});
