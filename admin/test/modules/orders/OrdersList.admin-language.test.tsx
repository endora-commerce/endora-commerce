import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';

/**
 * Issue #2602 — the order list's channel and method filters name a sales
 * channel, payment method or delivery method in the admin's language, which is
 * any enabled language, rather than in English first.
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

const { OrdersList } = await import('../../../../packages/modules/orders/src/admin/pages/OrdersList');

const BUNDLE = { ...shippedCoreBundle('en'), ...shippedModuleBundle('orders', 'en') };

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path.startsWith('/api/v1/admin/orders/statuses')) return Promise.resolve({ data: { statuses: [] } });
    if (path.startsWith('/api/v1/admin/orders/list-views')) return Promise.resolve({ data: [] });
    if (path.startsWith('/api/v1/admin/orders/custom-field-filters')) return Promise.resolve({ data: [] });
    if (path.startsWith('/api/v1/admin/sales-channels')) {
      return Promise.resolve({
        items: [
          { id: 'ch-1', code: 'web', name: { 'en-US': 'Web store', 'de-DE': 'Webshop' } },
          { id: 'ch-2', code: 'es', name: { 'es-ES': 'Tienda' } },
        ],
      });
    }
    if (path.startsWith('/api/v1/admin/payment-methods') || path.startsWith('/api/v1/admin/delivery-methods')) {
      return Promise.resolve({ data: [] });
    }
    return Promise.resolve({ data: [], pagination: { page: 1, pageSize: 20, total: 0 }, counts: {} });
  });
});

describe('OrdersList — admin language (#2602)', () => {
  it('names the sales channels in German in the channel filter', async () => {
    render(
      <TranslationProvider language="de" initialBundle={BUNDLE} initialFallbackBundle={BUNDLE}>
        {withSession(
          <MemoryRouter>
            <OrdersList />
          </MemoryRouter>,
          { session: adminSession({ permissions: ['*'] }) },
        )}
      </TranslationProvider>,
    );

    await waitFor(() =>
      expect(getSpy.mock.calls.some(([p]) => typeof p === 'string' && p.startsWith('/api/v1/admin/sales-channels'))).toBe(
        true,
      ),
    );
    await userEvent.click(await screen.findByLabelText('Sales channel'));

    expect(await screen.findByText('Webshop')).toBeInTheDocument();
    expect(screen.queryByText('Web store')).toBeNull();
    expect(screen.getByText('Tienda')).toBeInTheDocument();
  });
});
