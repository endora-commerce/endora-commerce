import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';

/**
 * Issue #2602 — an Organization's restrictions and its sales-channel checklist
 * name payment methods, delivery methods and channels in the admin's language,
 * which is any enabled language, not English or Polish first.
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

const { RestrictionsPanel } = await import('../../../../packages/modules/organizations/src/admin/panels/RestrictionsPanel');
const { SalesChannelChecklist } = await import(
  '../../../../packages/modules/organizations/src/admin/components/SalesChannelChecklist'
);

function renderInGerman(ui: ReactElement): ReturnType<typeof render> {
  return render(
    <TranslationProvider language="de" initialBundle={{}} initialFallbackBundle={{}}>
      {ui}
    </TranslationProvider>,
  );
}

beforeEach(() => {
  getSpy.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('RestrictionsPanel — admin language (#2602)', () => {
  it('names payment and delivery methods in German for a German admin', async () => {
    getSpy.mockImplementation((path: string) => {
      if (path.includes('payment-methods')) {
        return Promise.resolve({
          data: [{ id: 'pm-1', code: 'transfer', name: { en: 'Bank transfer', pl: 'Przelew', 'de-DE': 'Überweisung' } }],
        });
      }
      if (path.includes('delivery-methods')) {
        return Promise.resolve({ data: [{ id: 'dm-1', code: 'courier', name: { pl: 'Kurier', es: 'Mensajero' } }] });
      }
      if (path.includes('warehouses')) return Promise.resolve({ items: [] });
      return Promise.resolve({
        data: { organizationId: 'o-1', paymentMethodIds: [], deliveryMethodIds: [], warehouseIds: [], version: 1 },
      });
    });

    renderInGerman(
      <RestrictionsPanel organizationId="o-1" value={null} onChange={vi.fn()} onLoaded={vi.fn()} reloadKey={0} />,
    );

    expect(await screen.findByText('Überweisung')).toBeInTheDocument();
    expect(screen.queryByText('Bank transfer')).toBeNull();
    // No German name: the Polish one is not preferred over any other for a German admin,
    // but a name still comes before the code.
    expect(screen.getByText(/^(Kurier|Mensajero)$/)).toBeInTheDocument();
  });
});

describe('SalesChannelChecklist — admin language (#2602)', () => {
  it('names the channels in German for a German admin', () => {
    renderInGerman(
      <SalesChannelChecklist
        options={[
          {
            id: 'ch-1',
            code: 'web',
            name: { 'en-US': 'Web store', 'de-DE': 'Webshop' },
            active: true,
            systemDefault: false,
          },
        ]}
        value={['ch-1']}
        idPrefix="t"
        labelledBy="t-label"
      />,
    );

    expect(screen.getByText('Webshop (web)')).toBeInTheDocument();
    expect(screen.queryByText('Web store (web)')).toBeNull();
  });
});
