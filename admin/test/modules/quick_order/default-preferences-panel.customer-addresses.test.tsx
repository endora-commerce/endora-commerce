import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { passthroughBundle } from '../../helpers/render-with-i18n';

/**
 * `specs/173-b2c-address-book-merge/` release 2 — `GET
 * /api/v1/admin/customers/:id/addresses` answers `{ organization }`: the
 * personal list is gone with the personal address book. A customer's ordering
 * defaults offer that customer's Organization book, by kind.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      put: vi.fn(),
      post: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { DefaultPreferencesPanel } = await import(
  '../../../../packages/modules/quick_order/src/admin/components/DefaultPreferencesPanel'
);

const BUNDLE = passthroughBundle('core', ['defaultPreferences.billingAddress', 'defaultPreferences.shippingAddress']);
const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000c1';

function address(id: string, kind: 'delivery' | 'billing', street: string) {
  return {
    id,
    organizationId: '00000000-0000-4000-8000-0000000000f1',
    kind,
    recipientName: 'Anna Nowak',
    street,
    city: 'Gdańsk',
    postalCode: '80-001',
    country: 'PL',
    phone: null,
    isDefault: false,
  };
}

beforeEach(() => {
  getSpy.mockReset().mockImplementation(async (url: string) => {
    if (url.startsWith('/api/v1/admin/quick-order/preferences')) return { data: null };
    if (url === `/api/v1/admin/customers/${CUSTOMER_ID}/addresses`) {
      return {
        data: {
          organization: [
            address('00000000-0000-4000-8000-0000000000d1', 'delivery', 'ul. Dostawcza 1'),
            address('00000000-0000-4000-8000-0000000000b1', 'billing', 'ul. Fakturowa 2'),
          ],
        },
      };
    }
    if (url.startsWith('/api/v1/admin/payment-methods')) return { data: [] };
    if (url.startsWith('/api/v1/admin/delivery-methods')) return { data: [] };
    throw new Error(`unexpected url ${url}`);
  });
});

describe('DefaultPreferencesPanel — a customer’s addresses are their Organization book (spec 173 release 2)', () => {
  it('offers the Organization addresses by kind from an answer with no personal list', async () => {
    render(
      <TranslationProvider language="en" initialBundle={BUNDLE} initialFallbackBundle={BUNDLE}>
        <DefaultPreferencesPanel scope="customer" scopeId={CUSTOMER_ID} />
      </TranslationProvider>,
    );
    const shipping = await screen.findByLabelText('defaultPreferences.shippingAddress');
    expect(await within(shipping).findByRole('option', { name: /ul\. Dostawcza 1/ })).toBeInTheDocument();
    expect(within(shipping).queryByRole('option', { name: /ul\. Fakturowa 2/ })).toBeNull();
    const billing = screen.getByLabelText('defaultPreferences.billingAddress');
    expect(within(billing).getByRole('option', { name: /ul\. Fakturowa 2/ })).toBeInTheDocument();
  });
});
