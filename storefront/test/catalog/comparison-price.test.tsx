// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComparisonOwnerView } from '@endora-commerce/contracts';
import { ComparisonTable } from '../../components/ComparisonTable';
import { SharedComparisonTable } from '../../components/SharedComparisonTable';

/**
 * A comparison carries the net price alone, without the VAT rate. Both tables printed the raw amount
 * ("349 PLN"); they show it as the language writes it and say that it is net.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const column = (id: string, amount: number | null) => ({
  id,
  sku: `SKU-${id}`,
  name: `Drill ${id}`,
  slug: `drill-${id}`,
  type: 'simple' as const,
  primaryAssetUrl: null,
  price: amount === null ? null : { amount, currency: 'PLN' },
  available: true,
  addedAt: '2026-12-24T10:00:00.000Z',
});
const view: ComparisonOwnerView = {
  id: 'c',
  shareToken: 'token-token',
  displayMode: 'all',
  maxProducts: 4,
  products: [column('a', 1349), column('b', 14.4925), column('c', null)],
  comparableAttributes: [],
  pricedFor: 'channel',
  hiddenProductCount: 0,
  createdAt: '2026-12-24T10:00:00.000Z',
  updatedAt: '2026-12-24T10:00:00.000Z',
};

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/compare',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../../components/CompareAddToCartButton', () => ({ CompareAddToCartButton: () => null }));
vi.mock('../../lib/api/comparisons', async (original) => ({
  ...(await original<typeof import('../../lib/api/comparisons')>()),
  getMyComparison: async () => view,
  getSharedComparison: async () => ({ data: view, viewerIsOwner: false }),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function prices(table: ReactNode): Promise<string[]> {
  await act(async () => root.render(table));
  return [...container.querySelectorAll('.industria-cmp-card__price')].map((cell) =>
    (cell.textContent ?? '').replace(/[\u00a0\u202f]/g, ' '),
  );
}

describe.each([
  ['the buyer’s comparison', (locale: string) => <ComparisonTable locale={locale} salesChannelCode="web" />],
  ['a shared comparison', (locale: string) => <SharedComparisonTable token="token-token" locale={locale} salesChannelCode="web" />],
])('%s', (_name, table) => {
  it('shows a net price as the language writes it, and says that it is net', async () => {
    expect(await prices(table('pl-PL'))).toEqual(['1349,00 zł netto', '14,4925 zł netto', '—']);
  });

  it('does so in English', async () => {
    expect(await prices(table('en-US'))).toEqual(['PLN 1,349.00 net', 'PLN 14.4925 net', '—']);
  });
});
