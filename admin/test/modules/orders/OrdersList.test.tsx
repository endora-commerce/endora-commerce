import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { shippedModuleBundle } from '../../helpers/core-bundle';
import { developerIdLabels } from '../../helpers/developer-ids';

const getSpy = vi.fn();
const postSpy = vi.fn();

// **Re-keyed by feature 091's Phase 4 batch 15, and this is the trap batch 14
// found by sweeping rather than by running.** The mock named `@/lib/api-client`
// while the subject was under `admin/src`; the subject is inside a module
// package now and resolves `@endora-commerce/admin-kit/lib`, of which
// `@/lib/api-client` is only a re-export shim — so the old spelling intercepts
// nothing and vitest reports that by making the mock **inert** rather than by
// failing. `tsc` cannot see it: both specifiers compile.
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});


const { OrdersList } = await import('../../../../packages/modules/orders/src/admin/pages/OrdersList');

const BUNDLE = {
  core: {
    ...passthroughBundle('core', [
      'orders.field.search',
      'orders.bulk.changeStatus',
      'orders.bulk.targetStatus',
      'orders.bulk.apply',
    ])['core'],
    'common.rowSelection.selectAll': 'Select all rows on this page',
    'common.rowSelection.selectRow': 'Select {label}',
  },
  ...shippedModuleBundle('orders', 'en'),
};

function row(id: string, biz: string) {
  return {
    id,
    businessId: biz,
    customerName: 'Jan Kowalski',
    status: 'new',
    statusName: { en: 'New' },
    paymentStatus: 'awaiting_payment',
    organizationId: '00000000-0000-4000-8000-0000000000a1',
    organizationName: 'Acme',
    total: 99.5,
    currency: 'PLN',
    placedAt: '2026-05-22T12:00:00Z',
  };
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path.startsWith('/api/v1/admin/orders/statuses')) {
      return Promise.resolve({
        data: { statuses: [{ code: 'new', name: { en: 'New' } }, { code: 'pending', name: { en: 'Pending' } }] },
      });
    }
    if (path.startsWith('/api/v1/admin/orders/list-views')) return Promise.resolve({ data: [] });
    if (path.startsWith('/api/v1/admin/orders/custom-field-filters')) return Promise.resolve({ data: [] });
    return Promise.resolve({
      data: [row('o1', 'ORD-1'), row('o2', 'ORD-2')],
      pagination: { page: 1, pageSize: 20, total: 2 },
      counts: { new: 2 },
    });
  });
  postSpy.mockResolvedValue({ data: { changed: ['o1'], skipped: [] } });
});

function renderList(language: 'en' | 'pl' = 'en'): { container: HTMLElement } {
  return renderWithI18n(
    withSession(
      <MemoryRouter>
        <OrdersList />
      </MemoryRouter>,
      // The kit pager reads the admin's remembered page size, inside the session (issue #1500).
      { session: adminSession({ permissions: ['*'] }) },
    ),
    BUNDLE,
    { language },
  );
}

describe('OrdersList (desktop)', () => {
  it('names the selection checkboxes in words, not developer ids (#1475)', async () => {
    const { container } = renderList();
    expect(await screen.findByRole('checkbox', { name: 'Select ORD-2' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select all rows on this page' })).toBeInTheDocument();
    expect(developerIdLabels(container)).toEqual([]);
  });

  it('renders rows from the server with business IDs and customer names', async () => {
    renderList();
    await waitFor(() => expect(screen.getByText('#ORD-1')).toBeInTheDocument());
    expect(screen.getByText('#ORD-2')).toBeInTheDocument();
    expect(screen.getAllByText('Jan Kowalski').length).toBeGreaterThan(0);
  });

  it('sends the search term to the server (debounced)', async () => {
    renderList();
    await waitFor(() => expect(screen.getByText('#ORD-1')).toBeInTheDocument());
    await userEvent.type(screen.getByLabelText('orders.field.search'), 'acme');
    await waitFor(() =>
      expect(getSpy.mock.calls.some(([p]) => typeof p === 'string' && p.includes('q=acme'))).toBe(true),
    );
  });

  it('selects rows and runs a bulk status change', async () => {
    renderList();
    const first = await screen.findByRole('checkbox', { name: 'Select ORD-1' });
    await userEvent.click(first);
    // Bulk bar appears; open the dialog.
    await userEvent.click(screen.getByText('orders.bulk.changeStatus'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // Pick a target and apply.
    await userEvent.selectOptions(screen.getByLabelText('orders.bulk.targetStatus'), 'pending');
    await userEvent.click(screen.getByText('orders.bulk.apply'));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/orders/bulk/status', {
        orderIds: ['o1'],
        toStatusCode: 'pending',
      }),
    );
  });

  // Issue #1809 — the status names are stored per language; a Polish admin read the English one.
  it("names each order's status in the admin's language", async () => {
    getSpy.mockImplementation((path: string) => {
      if (path.startsWith('/api/v1/admin/orders/statuses')) {
        return Promise.resolve({
          data: {
            statuses: [
              { code: 'new', name: { en: 'New', pl: 'Nowy' } },
              { code: 'pending', name: { en: 'Pending', pl: 'Oczekujące' } },
            ],
          },
        });
      }
      if (path.startsWith('/api/v1/admin/orders/list-views')) return Promise.resolve({ data: [] });
      if (path.startsWith('/api/v1/admin/orders/custom-field-filters')) return Promise.resolve({ data: [] });
      return Promise.resolve({
        data: [row('o1', 'ORD-1')],
        pagination: { page: 1, pageSize: 20, total: 1 },
        counts: { new: 1 },
      });
    });
    renderList('pl');
    await waitFor(() => expect(screen.getAllByText('Nowy').length).toBeGreaterThan(0));
    expect(screen.queryByText('New')).toBeNull();
  });
});
