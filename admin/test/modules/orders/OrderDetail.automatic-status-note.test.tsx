import { StrictMode, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { passthroughBundle } from '../../helpers/render-with-i18n';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import ordersEn from '../../../../packages/modules/orders/i18n/en.json';
import ordersPl from '../../../../packages/modules/orders/i18n/pl.json';

/**
 * Issue #3976 — the internal note `orders` writes when a payment or a shipment
 * asked for the status its method names and the order could not be moved
 * there, read in the operator's language: the statuses by the names the shop
 * gives them, the method by the name the order recorded in that language.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

// The overview's values panel (feature 055) reads the Order definitions on its
// own; it is not what this suite is about, and leaving it out lets the suite
// prove the system note needs no definition read of its own (V3).
vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  return { ...actual, CustomFieldValuesPanel: () => null };
});

const { OrderDetail } = await import('../../../../packages/modules/orders/src/admin/pages/OrderDetail');

const ORDER = {
  id: 'o1',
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

const NOTE = {
  id: 'c-auto',
  body: 'A payment was recorded, but the order status "gone" set on payment method "PM" does not exist. The order stays in "New".',
  isCustomerVisible: false,
  notifyCustomer: false,
  authorAdminUserId: null,
  authorCustomerAccountId: null,
  systemNote: {
    kind: 'automatic_status_not_applied',
    source: 'payment',
    refusal: 'unknown_status',
    to: 'gone',
    from: 'new',
    method: { code: 'pm', name: 'PM', names: { en: 'Bank transfer', pl: 'Przelew' } },
  },
  createdAt: '2026-05-22T12:30:00Z',
};

let comments: unknown[] = [];

beforeEach(() => {
  comments = [NOTE];
  getSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/orders/o1') return Promise.resolve({ data: ORDER });
    if (path === '/api/v1/admin/orders/statuses') {
      return Promise.resolve({
        data: {
          statuses: [
            { code: 'new', name: { en: 'New', pl: 'Nowy' }, isTerminal: false },
            { code: 'shipment_sent', name: { en: 'Shipment Sent', pl: 'Przesyłka wysłana' }, isTerminal: false },
          ],
          transitions: [],
        },
      });
    }
    if (path === '/api/v1/admin/orders/o1/comments') return Promise.resolve({ data: comments });
    return Promise.resolve({ data: [] });
  });
});

const CORE = passthroughBundle('core', [
  'orderDetail.tabs.comments',
  'orderDetail.comments.internal',
  'orderDetail.comments.byStaff',
  'orderDetail.comments.byCustomer',
]).core!;

type Bundle = Record<string, string>;
const text = (bundle: Bundle, key: string, params: Record<string, string> = {}): string =>
  bundle[key]!.replace(/\{(\w+)\}/g, (_m, name: string) => params[name] ?? '');

async function openComments(orders: Bundle, language: 'en' | 'pl'): Promise<HTMLElement[]> {
  const wrapper = ({ children }: { children: ReactNode }): ReactElement => (
    <TranslationProvider language={language} initialBundle={{ core: CORE, orders }}>
      <>{children}</>
    </TranslationProvider>
  );
  render(
    <StrictMode>
      {withSession(
        <MemoryRouter initialEntries={['/orders/o1']}>
          <Routes>
            <Route path="/orders/:id" element={<OrderDetail />} />
          </Routes>
        </MemoryRouter>,
        { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['orders', 'payments'] }) },
      )}
    </StrictMode>,
    { wrapper },
  );
  await userEvent.click(await screen.findByText('orderDetail.tabs.comments'));
  await waitFor(() => expect(screen.getAllByTestId('order-comment')).toHaveLength(comments.length));
  return screen.getAllByTestId('order-comment');
}

const KEY = 'orderDetail.comments.systemNote.automaticStatusNotApplied';

describe.each([
  ['en', ordersEn as Bundle, 'Bank transfer', 'New', 'Shipment Sent'],
  ['pl', ordersPl as Bundle, 'Przelew', 'Nowy', 'Przesyłka wysłana'],
] as const)('OrderDetail — the note of an automatic status move not made (%s)', (language, orders, method, from, sent) => {
  it('says what the payment asked for and where the order stays, internal and by System', async () => {
    const [note] = await openComments(orders, language);
    expect(within(note!).getByText(text(orders, 'orderDetail.comments.systemAuthor'))).toBeInTheDocument();
    expect(within(note!).getByText('orderDetail.comments.internal')).toBeInTheDocument();
    expect(
      within(note!).getByText(text(orders, `${KEY}.payment.unknown_status`, { to: 'gone', method, from })),
    ).toBeInTheDocument();
    expect(within(note!).queryByText(NOTE.body)).toBeNull();
  });

  it('names a status that cannot be reached, for a shipment, by the shop’s name for it', async () => {
    comments = [
      {
        ...NOTE,
        systemNote: {
          ...NOTE.systemNote,
          source: 'shipment',
          refusal: 'not_permitted',
          to: 'shipment_sent',
          method: { code: 'dm', name: 'Courier' },
        },
      },
    ];
    const [note] = await openComments(orders, language);
    expect(
      within(note!).getByText(text(orders, `${KEY}.shipment.not_permitted`, { to: sent, method: 'Courier', from })),
    ).toBeInTheDocument();
  });

  it('ships a sentence for both sources and both refusals, different in each language', () => {
    for (const source of ['payment', 'shipment']) {
      for (const refusal of ['unknown_status', 'not_permitted']) {
        const key = `${KEY}.${source}.${refusal}`;
        expect((ordersEn as Bundle)[key], `en ${key}`).toBeTruthy();
        expect((ordersPl as Bundle)[key], `pl ${key}`).toBeTruthy();
        expect((ordersPl as Bundle)[key]).not.toBe((ordersEn as Bundle)[key]);
      }
    }
  });
});
