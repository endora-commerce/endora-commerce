import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { orgSalesChannels } from './org-sales-channels';
import { byId } from '../../helpers/developer-ids';

/**
 * Issue #2471 — the order create screen reads `?returnTo=` through the kit's one rule
 * (`readReturnTo`, `packages/admin-kit/src/lib/return-to.ts`), as the quote request create
 * screen does. A value with a control character or whitespace in it names no return address:
 * a browser drops tabs and line breaks from a URL before it reads it, so `/\t/other.example`
 * would be followed as `//other.example`, another host. The screen falls back to its own
 * default — the header back link and Cancel lead to Orders, and a created order opens itself.
 *
 * The cases are the ones `admin/test/kit/kit-return-to.test.ts` holds for the helper.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const navigateSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...a: unknown[]) => getSpy(...a),
      post: (...a: unknown[]) => postSpy(...a),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => navigateSpy };
});

const { OrderCreatePage } = await import('../../../../packages/modules/orders/src/admin/pages/OrderCreatePage');

const CUSTOMER = {
  id: 'cust-1',
  email: 'jan@acme.test',
  firstName: 'Jan',
  lastName: 'Kowalski',
  organizationName: 'Acme',
  organizationId: 'org-1',
};
const ORG_ADDRESS = {
  id: 'addr-1',
  recipientName: 'Acme HQ',
  street: 'Main 1',
  city: 'Warsaw',
  postalCode: '00-001',
  country: 'PL',
  isDefault: true,
};
const PRODUCT = { id: 'prod-1', sku: 'SKU-1', slug: 'p1', status: 'active', name: 'Widget' };
const PREVIEW = {
  lines: [{ productId: 'prod-1', quantity: 1, unitPrice: '10.00', currency: 'PLN', lineTotal: 10 }],
  summary: {
    subtotal: 10,
    taxTotal: 0,
    deliveryTotal: 0,
    paymentSurcharge: 0,
    discountTotal: 0,
    total: 10,
    currency: 'PLN',
  },
  messages: [],
};

const QUICK_SEARCH = 'orderCreate.items.quickSearch';

const BUNDLE = passthroughBundle('core', [
  'common.action.back',
  'orders.page.title',
  'common.action.cancel',
  'orderCreate.field.customer',
  'orderCreate.field.salesChannel',
  'orderCreate.field.paymentMethod',
  'orderCreate.field.deliveryMethod',
  'orderCreate.field.product',
  'orderCreate.field.quantity',
  QUICK_SEARCH,
  'orderCreate.submit',
]);

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  navigateSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path.includes('/addresses')) {
      return Promise.resolve({ data: { personal: [], organization: [ORG_ADDRESS] } });
    }
    if (path === '/api/v1/admin/customers/cust-1') return Promise.resolve({ data: CUSTOMER });
    if (path.startsWith('/api/v1/admin/customers')) return Promise.resolve({ data: [CUSTOMER] });
    if (path.startsWith('/api/v1/admin/catalog/products')) return Promise.resolve({ data: [PRODUCT] });
    if (path.endsWith('/sales-channels')) {
      return Promise.resolve(orgSalesChannels([{ id: 'chan-1', code: 'CH', name: { 'en-US': 'Channel 1' }, active: true }]));
    }
    if (path.startsWith('/api/v1/admin/payment-methods')) {
      return Promise.resolve({ data: [{ id: 'pay-1', code: 'PM', name: { 'en-US': 'Payment 1' }, status: 'active' }] });
    }
    if (path.startsWith('/api/v1/admin/delivery-methods')) {
      return Promise.resolve({ data: [{ id: 'del-1', code: 'DM', name: { 'en-US': 'Delivery 1' }, status: 'active' }] });
    }
    if (path.startsWith('/api/v1/dictionary')) return Promise.resolve({ data: { countries: [] } });
    return Promise.resolve({ data: [] });
  });
  postSpy.mockImplementation((path: string) => {
    if (path.endsWith('/orders/preview')) return Promise.resolve({ data: PREVIEW });
    return Promise.resolve({ data: { id: 'new-order-1' } });
  });
});

function renderPage(entry: string): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[entry]}>
        <OrderCreatePage />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: ['orders', 'quick_order'] }),
      },
    ),
    BUNDLE,
  );
}

async function pick(combo: HTMLElement, optionLabel: string): Promise<void> {
  await userEvent.click(combo);
  await userEvent.click(await screen.findByRole('option', { name: new RegExp(optionLabel) }));
}

function cancelLink(): HTMLElement {
  const bar = screen.getByText('orderCreate.submit').closest<HTMLElement>('[data-slot="sticky-form-actions"]');
  expect(bar).not.toBeNull();
  return within(bar!).getByRole('link', { name: 'common.action.cancel' });
}

const REFUSED: ReadonlyArray<[string, string]> = [
  ['a tab after the slash', 'returnTo=%2F%09%2Fother.example'],
  ['a line break', 'returnTo=%2F%0Afoo'],
  ['a carriage return before a second slash', 'returnTo=%2F%0D%2Fother.example'],
  ['a space', 'returnTo=%2Ffoo%20bar'],
  ['a DEL', 'returnTo=%2Ffoo%7F'],
  ['a NUL', 'returnTo=%2Ffoo%00'],
  ['two slashes', 'returnTo=%2F%2Fother'],
  ['a slash and a backslash', 'returnTo=%2F%5Cother'],
];

describe('OrderCreatePage — the return address (#2471)', () => {
  it.each(REFUSED)('falls back to Orders for a return address with %s', (_label, query) => {
    renderPage(`/orders/new?${query}`);
    expect(screen.queryByRole('link', { name: 'common.action.back' })).toBeNull();
    expect(screen.getByRole('link', { name: 'orders.page.title' })).toHaveAttribute('href', '/orders');
    expect(cancelLink()).toHaveAttribute('href', '/orders');
  });

  it('still follows a return address inside the application', () => {
    renderPage(`/orders/new?${new URLSearchParams({ returnTo: '/crm/opportunities?tab=links' }).toString()}`);
    expect(screen.getByRole('link', { name: 'common.action.back' })).toHaveAttribute(
      'href',
      '/crm/opportunities?tab=links',
    );
    expect(cancelLink()).toHaveAttribute('href', '/crm/opportunities?tab=links');
  });

  it('opens the created order rather than a refused return address', async () => {
    renderPage('/orders/new?customerAccountId=cust-1&salesChannelId=chan-1&returnTo=%2F%09%2Fother.example');
    await waitFor(() => expect(byId('customerAccountId')).toHaveValue('Jan Kowalski'));
    await pick(byId('paymentMethodId'), 'Payment 1');
    await pick(byId('deliveryMethodId'), 'Delivery 1');
    await userEvent.type(screen.getByLabelText(QUICK_SEARCH), 'Wid');
    await pick(screen.getByLabelText(QUICK_SEARCH), 'Widget');
    const submit = screen.getByText('orderCreate.submit');
    await waitFor(() => expect(submit).not.toBeDisabled());
    await userEvent.click(submit);

    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith('/orders/new-order-1'));
    expect(navigateSpy).not.toHaveBeenCalledWith(expect.stringContaining('other.example'), expect.anything());
  });
});
