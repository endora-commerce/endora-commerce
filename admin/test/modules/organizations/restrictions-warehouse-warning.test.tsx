import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_WAREHOUSE_ID } from '@endora-commerce/contracts';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';

/** Issue #3840 — a warehouse list that leaves nothing to order on a channel says so, before the Save. */
const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: { get: (...args: unknown[]) => getSpy(...args), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const { RestrictionsPanel } = await import('../../../../packages/modules/organizations/src/admin/panels/RestrictionsPanel');

const NONE = { paymentMethodIds: [], deliveryMethodIds: [], warehouseIds: [] };
const channel = (id: string, active = true) => ({ id, code: id, name: { en: id }, active, systemDefault: false });

/** Warehouses `w-1`, `w-2` and the default one are active; `w-off` is not. */
const bound: Record<string, string[]> = { shop: ['w-1'], outlet: ['w-2'], bare: ['w-off'], closed: ['w-2'], foreign: ['w-2'] };

function show(warehouseIds: string[]) {
  render(
    <TranslationProvider language="en" initialBundle={{}} initialFallbackBundle={{}}>
      <RestrictionsPanel
        organizationId="o-1"
        value={{ ...NONE, warehouseIds }}
        onChange={vi.fn()}
        onLoaded={vi.fn()}
        reloadKey={0}
      />
    </TranslationProvider>,
  );
}

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockImplementation(async (path: string) => {
    const ofChannel = /sales-channels\/([^/]+)\/warehouses$/.exec(path);
    if (ofChannel) return { items: bound[ofChannel[1]!]!.map((warehouseId) => ({ warehouseId })) };
    if (path.endsWith('/sales-channels')) {
      return {
        data: {
          organizationId: 'o-1',
          assignedSalesChannelIds: ['shop', 'outlet', 'bare', 'closed'],
          options: [channel('shop'), channel('outlet'), channel('bare'), channel('closed', false), channel('foreign')],
        },
      };
    }
    if (path.includes('/admin/warehouses')) {
      return { items: ['w-1', 'w-2', DEFAULT_WAREHOUSE_ID].map((id) => ({ id, name: `Warehouse ${id}`, code: id })) };
    }
    if (path.endsWith('/restrictions')) return { data: { organizationId: 'o-1', ...NONE, version: 1 } };
    return { data: [] };
  });
});

const warning = () => document.querySelector('[data-warehouses-leave-nothing]');

describe('RestrictionsPanel — a warehouse list that leaves nothing (#3840)', () => {
  it('names the active channels of the organization that no listed warehouse serves', async () => {
    show(['w-1']);
    await waitFor(() => expect(warning()).not.toBeNull());
    expect(warning()?.getAttribute('data-warehouses-leave-nothing')).toBe('outlet,bare');
  });

  it('a channel with no active warehouse sells from the default one', async () => {
    show(['w-1', 'w-2', DEFAULT_WAREHOUSE_ID]);
    await screen.findByText('Warehouse w-1');
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/sales-channels/bare/warehouses'));
    expect(warning()).toBeNull();
  });

  it('asks nothing and says nothing while no warehouse is listed', async () => {
    show([]);
    await screen.findByText('Warehouse w-1');
    expect(warning()).toBeNull();
    expect(getSpy.mock.calls.some(([path]) => String(path).includes('sales-channels'))).toBe(false);
  });
});
