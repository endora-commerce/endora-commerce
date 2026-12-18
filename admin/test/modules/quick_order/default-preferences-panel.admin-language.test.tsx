import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { passthroughBundle } from '../../helpers/render-with-i18n';

/**
 * Issue #2602 — the ordering-defaults panel names payment and delivery methods
 * in the admin's language, which is any enabled language, rather than in
 * English or Polish first.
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

const BUNDLE = passthroughBundle('core', ['defaultPreferences.paymentMethod', 'defaultPreferences.deliveryMethod']);

beforeEach(() => {
  getSpy.mockReset().mockImplementation(async (url: string) => {
    if (url.startsWith('/api/v1/admin/quick-order/preferences')) return { data: null };
    if (url.includes('/addresses')) return { data: { personal: [], organization: [] } };
    if (url.startsWith('/api/v1/admin/payment-methods')) {
      return { data: [{ id: 'pm1', code: 'transfer', name: { en: 'Transfer', pl: 'Przelew', 'de-DE': 'Überweisung' } }] };
    }
    if (url.startsWith('/api/v1/admin/delivery-methods')) {
      return { data: [{ id: 'dm1', code: 'courier', name: { pl: 'Kurier', 'de-AT': 'Zusteller' } }] };
    }
    throw new Error(`unexpected url ${url}`);
  });
});

describe('DefaultPreferencesPanel — admin language (#2602)', () => {
  it('names the methods in German for a German admin', async () => {
    render(
      <TranslationProvider language="de" initialBundle={BUNDLE} initialFallbackBundle={BUNDLE}>
        <DefaultPreferencesPanel scope="customer" scopeId="00000000-0000-4000-8000-0000000000c1" />
      </TranslationProvider>,
    );

    const payment = await screen.findByLabelText('defaultPreferences.paymentMethod');
    expect(await within(payment).findByRole('option', { name: 'Überweisung' })).toBeInTheDocument();
    // `de` takes `de-AT` through its primary language, before the Polish name.
    const delivery = screen.getByLabelText('defaultPreferences.deliveryMethod');
    expect(within(delivery).getByRole('option', { name: 'Zusteller' })).toBeInTheDocument();
  });
});
