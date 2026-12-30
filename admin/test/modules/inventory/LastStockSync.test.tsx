import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { screen, waitFor } from '@testing-library/react';
import type { StockSyncSummary } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/**
 * `specs/219-erp-stock-sync/` FR-023 — the Inventory screen's "last stock
 * synchronisation" section: hidden when no synchronisation ever completed (or
 * the read fails), otherwise when, where, what changed and the unknown SKUs.
 */
const bundle = (language: string): Record<string, string> =>
  JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/inventory/i18n/${language}.json`), 'utf8'),
  ) as Record<string, string>;

const get = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return { ...actual, apiClient: { get: (...args: unknown[]) => get(...args) } };
});

const summary: StockSyncSummary = {
  syncId: '00000000-0000-4000-8000-0000000000a1',
  status: 'completed',
  snapshotAt: '2026-12-22T09:00:00.000Z',
  warehouseCode: 'main',
  sourceSystem: 'erp',
  startedAt: '2026-12-22T09:01:00.000Z',
  expiresAt: '2026-12-22T10:01:00.000Z',
  completedAt: '2026-12-22T09:02:00.000Z',
  receivedBatches: [1, 2],
  counts: { received: 1200, recognised: 1197, unknown: 103, changed: 40, zeroed: 3, releasedAllocations: 2 },
  unknownSkus: Array.from({ length: 100 }, (_, i) => `UNKNOWN-${String(i).padStart(3, '0')}`),
};

async function mount(language: 'en' | 'pl' = 'en'): Promise<{ container: HTMLElement; t: Record<string, string> }> {
  const { LastStockSync } = await import('../../../../packages/modules/inventory/src/admin/components/LastStockSync');
  const t = bundle(language);
  const { container } = renderWithI18n(<LastStockSync />, { inventory: t }, { language });
  return { container, t };
}

afterEach(() => get.mockReset());

describe('the last stock synchronisation', () => {
  it('renders nothing when no synchronisation ever completed', async () => {
    get.mockResolvedValue({ data: null });
    const { container } = await mount();
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/v1/admin/inventory/stock-syncs/latest'));
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when the read fails', async () => {
    get.mockRejectedValue(new Error('boom'));
    const { container } = await mount();
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it.each(['en', 'pl'] as const)('shows the figures and the unknown SKUs in %s', async (language) => {
    get.mockResolvedValue({ data: summary });
    const { t } = await mount(language);
    const heading = await screen.findByText(t['stockSync.latest.title'] as string);
    expect(heading).toBeInTheDocument();
    expect(screen.getByText(t['stockSync.latest.zeroed'] as string)).toBeInTheDocument();
    expect(screen.getByText(t['stockSync.latest.releasedAllocations'] as string)).toBeInTheDocument();
    expect(screen.getByText(/main/)).toBeInTheDocument();
    // 103 unknown, 100 listed: the disclosure says only the first are shown.
    expect(
      screen.getByText(
        (t['stockSync.latest.unknownSkusFirst'] as string).replace('{shown}', '100').replace('{count}', '103'),
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(100);
  });

  it('names the products and variants a run by variant SKUs left something to do for (issue #3558)', async () => {
    const none = { count: 0, skus: [] };
    get.mockResolvedValue({
      data: {
        ...summary,
        unknownSkus: [],
        variantStock: {
          switchedToPerVariant: { count: 250, skus: ['SHIRT-1', 'SHIRT-2'] },
          stockLeftElsewhere: { count: 1, skus: ['SHIRT-2'] },
          partialProducts: none,
          variantsNotInRun: none,
          ignoredProductQuantities: none,
        },
      },
    });
    const { container } = await mount();
    await screen.findByText('Products that still share their stock because another warehouse has stock of them. They have the quantity sent for the product, or else the sum of its variants: 1');
    expect([...container.querySelectorAll('summary')].map((line) => line.textContent)).toEqual([
      'Products that still share their stock because another warehouse has stock of them. They have the quantity sent for the product, or else the sum of its variants: 1',
      'Products counted per variant from this synchronisation on: 250 (the first 2 are listed)',
    ]);
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['SHIRT-2', 'SHIRT-1', 'SHIRT-2']);
  });
});
