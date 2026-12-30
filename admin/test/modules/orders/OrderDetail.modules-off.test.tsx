import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #3845 — what of the order's page another module serves goes with that module: the Delivery
 * tab with `shipments`, *Clone to quote* with `quote_requests`, the invoice actions with `invoices`.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();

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

const { OrderDetail } = await import('../../../../packages/modules/orders/src/admin/pages/OrderDetail');

const CORE_EN = JSON.parse(
  readFileSync(resolve(process.cwd(), '../packages/modules/_i18n/i18n/en.json'), 'utf8'),
) as Record<string, string>;
const ORDERS_EN = JSON.parse(
  readFileSync(resolve(process.cwd(), '../packages/modules/orders/i18n/en.json'), 'utf8'),
) as Record<string, string>;
const text = (key: string): string => {
  const value = CORE_EN[key];
  if (value === undefined) throw new Error(`no core key ${key}`);
  return value;
};

const ORDER = {
  id: 'o1',
  businessId: 'ORD-0001',
  organizationId: '00000000-0000-4000-8000-0000000000a1',
  placedByCustomerAccountId: '00000000-0000-4000-8000-0000000000c1',
  status: 'new',
  paymentStatus: 'awaiting_payment',
  deliveryAddress: { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
  billingAddress: { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
  deliveryMethod: { code: 'dm', name: { en: 'DM' }, cost: 0 },
  paymentMethod: { code: 'pm', name: { en: 'PM' }, kind: 'bank_transfer' },
  items: [],
  subtotal: 10,
  taxTotal: 0,
  discountTotal: 0,
  deliveryTotal: 0,
  total: 10,
  currency: 'PLN',
  customerNote: null,
  placedAt: '2026-05-22T12:00:00Z',
};

const ALL = ['orders', 'payments', 'invoices', 'quote_requests', 'shipments'];

function renderDetail(off: string | null, tab = ''): void {
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/orders/o1') return Promise.resolve({ data: ORDER });
    if (path === '/api/v1/admin/orders/statuses') {
      return Promise.resolve({ data: { statuses: [{ code: 'new', name: { en: 'New' }, isTerminal: false }], transitions: [] } });
    }
    return Promise.resolve({ data: [] });
  });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/orders/o1${tab}`]}>
        <Routes>
          <Route path="/orders/:id" element={<OrderDetail />} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: ALL.filter((id) => id !== off), absent: off === null ? [] : [off] }),
        contributions: [],
      },
    ),
    { core: CORE_EN, orders: ORDERS_EN },
  );
}

const asked = (part: string): string[] => getSpy.mock.calls.map(([path]) => String(path)).filter((path) => path.includes(part));
const deliveryTab = (): HTMLElement | null => screen.queryByRole('tab', { name: text('orderDetail.tabs.delivery') });
const issueInvoice = (): HTMLElement | null => screen.queryByRole('button', { name: text('orderDetail.issueInvoice.action') });

async function moreEntries(): Promise<string[]> {
  await userEvent.click(await screen.findByRole('button', { name: text('common.action.more') }));
  return within(await screen.findByRole('menu'))
    .getAllByRole('menuitem')
    .map((item) => item.textContent?.trim() ?? '');
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
});

describe('OrderDetail — without the module that serves it (#3845)', () => {
  it('shows all of it with every module on', async () => {
    renderDetail(null, '?tab=delivery');
    await waitFor(() => expect(issueInvoice()).toBeInTheDocument());
    expect(deliveryTab()).toHaveAttribute('aria-selected', 'true');
    expect(asked('/shipments')).toHaveLength(1);
    expect(await moreEntries()).toContain(text('orderDetail.cloneToQuote.action'));
  });

  it('has no Delivery tab with shipments off; its address opens Overview and nothing is asked', async () => {
    renderDetail('shipments', '?tab=delivery');
    expect(await screen.findByRole('tab', { name: text('orderDetail.tabs.overview') })).toHaveAttribute('aria-selected', 'true');
    expect(deliveryTab()).toBeNull();
    expect(asked('/shipments')).toEqual([]);
  });

  it('does not offer Clone to quote with quote requests off', async () => {
    renderDetail('quote_requests');
    const entries = await moreEntries();
    expect(entries).toContain(text('orderDetail.reorder.action'));
    expect(entries).not.toContain(text('orderDetail.cloneToQuote.action'));
  });

  it('offers no invoice action and reads no invoice with invoices off', async () => {
    renderDetail('invoices');
    expect(await moreEntries()).toEqual([text('orderDetail.reorder.action'), text('orderDetail.cloneToQuote.action')]);
    expect(issueInvoice()).toBeNull();
    expect(asked('/invoices')).toEqual([]);
  });
});
