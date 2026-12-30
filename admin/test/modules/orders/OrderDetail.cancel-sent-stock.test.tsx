import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { passthroughBundle, renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import en from '../../../../packages/modules/orders/i18n/en.json';
import pl from '../../../../packages/modules/orders/i18n/pl.json';

/**
 * Issue #3841 — cancelling a sent order gives nothing back to the stock: its pieces have left the
 * warehouse. The confirm step of the cancellation says so, and lists the products and quantities
 * to add by hand when the parcel comes back. Asserted from the module's own shipped bundles, in
 * both languages.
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

const LINE_A = '00000000-0000-4000-8000-00000000a001';
const LINE_B = '00000000-0000-4000-8000-00000000a002';

const item = (id: string, name: string, sku: string, quantity: number, variant: { sku: string; label: string } | null = null) => ({
  id,
  productId: '00000000-0000-4000-8000-00000000b001',
  productSnapshot: { sku, name, primaryAssetUrl: null },
  variantSnapshot: variant,
  quantity,
  unitPrice: 10,
  taxRate: 23,
  lineTotal: 10 * quantity,
  groupId: null,
  position: 0,
});

const orderWith = (stockOnCancel?: unknown): Record<string, unknown> => ({
  id: 'o1',
  organizationId: '00000000-0000-4000-8000-0000000000a1',
  placedByCustomerAccountId: '00000000-0000-4000-8000-0000000000c1',
  status: 'shipment_sent',
  paymentStatus: 'awaiting_payment',
  deliveryAddress: { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
  billingAddress: { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
  deliveryMethod: { code: 'dm', name: { en: 'DM' }, cost: 0 },
  paymentMethod: { code: 'pm', name: { en: 'PM' }, kind: 'bank_transfer' },
  items: [
    item(LINE_A, 'Hammer', 'HAM-1', 2),
    item(LINE_B, 'Shirt', 'SHIRT', 5, { sku: 'SHIRT-RED-M', label: 'Colour: Red · Size: M' }),
  ],
  subtotal: 70,
  taxTotal: 0,
  discountTotal: 0,
  deliveryTotal: 0,
  total: 70,
  currency: 'PLN',
  customerNote: null,
  placedAt: '2026-12-20T12:00:00Z',
  ...(stockOnCancel ? { stockOnCancel } : {}),
});

const GRAPH = {
  statuses: [
    { code: 'shipment_sent', name: { en: 'Shipment Sent', pl: 'Przesyłka wysłana' }, isTerminal: false },
    { code: 'completed', name: { en: 'Completed', pl: 'Zakończone' }, isTerminal: true },
    { code: 'cancelled', name: { en: 'Cancelled', pl: 'Anulowane' }, isTerminal: true },
  ],
  transitions: [
    { fromStatusCode: 'shipment_sent', toStatusCode: 'completed' },
    { fromStatusCode: 'shipment_sent', toStatusCode: 'cancelled' },
  ],
};

const CORE = passthroughBundle('core', [
  'orderDetail.fields.orderStatus',
  'orderDetail.statusChange.orderTitle',
  'orderDetail.statusChange.orderConsequence',
  'common.statusChange.change',
  'common.statusChange.continue',
  'common.statusChange.confirm',
  'common.statusChange.noTransitions',
]).core!;

function renderDetail(bundle: Record<string, string>, stockOnCancel?: unknown, language: 'en' | 'pl' = 'en'): void {
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/orders/o1') return Promise.resolve({ data: orderWith(stockOnCancel) });
    if (path === '/api/v1/admin/orders/statuses') return Promise.resolve({ data: GRAPH });
    return Promise.resolve({ data: [] });
  });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/orders/o1']}>
        <Routes>
          <Route path="/orders/:id" element={<OrderDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['orders'] }) },
    ),
    { core: CORE, orders: bundle },
    { language },
  );
}

async function confirmStepFor(target: string): Promise<HTMLElement> {
  const button = await screen.findByRole('button', { name: 'common.statusChange.change orderDetail.fields.orderStatus' });
  await waitFor(() => expect(button).toBeEnabled());
  await userEvent.click(button);
  const dialog = await screen.findByRole('dialog', { name: 'orderDetail.statusChange.orderTitle' });
  await userEvent.click(within(dialog).getByRole('radio', { name: target }));
  await userEvent.click(within(dialog).getByRole('button', { name: 'common.statusChange.continue' }));
  return dialog;
}

const SENT = { lines: [{ orderItemId: LINE_A, units: 2 }, { orderItemId: LINE_B, units: 5 }] };

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
});

describe('OrderDetail — cancelling a sent order (#3841)', () => {
  it('says nothing comes back to the stock and lists what to add by hand, in English', async () => {
    renderDetail(en, SENT);
    const dialog = await confirmStepFor('Cancelled');
    const note = within(dialog).getByRole('region', { name: en['cancelSentStock.title'] });
    expect(note).toHaveTextContent(en['cancelSentStock.description']);
    const rows = within(note).getAllByRole('listitem').map((row) => row.textContent);
    expect(rows).toEqual([
      expect.stringContaining('Hammer'),
      expect.stringContaining('Shirt'),
    ]);
    expect(rows[0]).toContain('HAM-1');
    expect(rows[0]).toContain('2');
    expect(rows[1]).toContain('SHIRT-RED-M');
    expect(rows[1]).toContain('Colour: Red · Size: M');
    expect(rows[1]).toContain('5');
  });

  it('says the same in Polish', async () => {
    renderDetail(pl, SENT, 'pl');
    const dialog = await confirmStepFor('Anulowane');
    const note = within(dialog).getByRole('region', { name: pl['cancelSentStock.title'] });
    expect(note).toHaveTextContent(pl['cancelSentStock.description']);
    expect(within(note).getAllByRole('listitem')).toHaveLength(2);
  });

  it('lists only the lines the server names', async () => {
    renderDetail(en, { lines: [{ orderItemId: LINE_B, units: 3 }] });
    const dialog = await confirmStepFor('Cancelled');
    const note = within(dialog).getByRole('region', { name: en['cancelSentStock.title'] });
    const rows = within(note).getAllByRole('listitem');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('3');
  });

  // A sent order whose pieces the server cannot list — one sent before the upgrade, sent while the
  // switch was off or placed straight into a sent status, whose cancel releases as on master, or an
  // ERP-confirmed order whose consume has not run — still gets one general sentence, and no list.
  it.each([
    ['English', en, 'Cancelled', 'en'],
    ['Polish', pl, 'Anulowane', 'pl'],
  ] as const)('says in one sentence, in %s, that the stock does not come back by itself when there is nothing to list', async (_name, bundle, target, language) => {
    renderDetail(bundle, { lines: [], unlisted: true }, language);
    const dialog = await confirmStepFor(target);
    const note = within(dialog).getByRole('region', { name: bundle['cancelSentStock.title'] });
    expect(note).toHaveTextContent(bundle['cancelSentStock.unlisted']);
    expect(note).not.toHaveTextContent(bundle['cancelSentStock.description']);
    expect(within(note).queryByRole('list')).not.toBeInTheDocument();
  });

  it('ships the general sentence as the coordinator worded it', () => {
    expect(en['cancelSentStock.unlisted']).toBe(
      'This order was already sent. Its pieces do not come back to the stock by themselves: check the stock after cancelling.',
    );
    expect(pl['cancelSentStock.unlisted']).toBe(
      'To zamówienie zostało już wysłane. Sztuki nie wrócą same na stan: sprawdź stan po anulowaniu.',
    );
  });

  it('shows nothing for an order the server names no stock for', async () => {
    renderDetail(en);
    const dialog = await confirmStepFor('Cancelled');
    expect(within(dialog).queryByRole('region', { name: en['cancelSentStock.title'] })).not.toBeInTheDocument();
  });

  it('shows nothing on the way to another status', async () => {
    renderDetail(en, SENT);
    const dialog = await confirmStepFor('Completed');
    expect(within(dialog).queryByRole('region', { name: en['cancelSentStock.title'] })).not.toBeInTheDocument();
  });
});
