import { expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWithI18n } from '../../helpers/render-with-i18n';

const chart = vi.hoisted(() => ({ bars: [] as Array<[string, number]> }));
const stats = vi.fn();

/** Issue #3882 — the choices were written in English in the page, whatever the panel's language. */

vi.mock('@endora-commerce/admin-kit/components', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>('@endora-commerce/admin-kit/components')),
  EChart: ({ option }: { option: { xAxis: { data: string[] }; series: Array<{ data: number[] }> } }) => {
    chart.bars = option.xAxis.data.map((name, index) => [name, option.series[0]!.data[index]!]);
    return null;
  },
}));
vi.mock('../../../../packages/modules/promotions/src/admin/api/promotions-client', () => ({
  promotionsClient: { stats: (_id: string, groupBy: string) => stats(groupBy) },
}));

const { PromotionStatsPage } = await import('../../../../packages/modules/promotions/src/admin/pages/PromotionStatsPage');

const PL = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/modules/promotions/i18n/pl.json'), 'utf8')) as Record<
  string,
  string
>;

function open(breakdown: Array<Record<string, unknown>>): void {
  stats.mockImplementation((groupBy: string) =>
    Promise.resolve({ totalUses: 1, totalDiscount: 5, currency: 'PLN', groupBy, breakdown }),
  );
  renderWithI18n(
    <MemoryRouter initialEntries={['/promotions/p1/stats']}>
      <Routes>
        <Route path="/promotions/:id/stats" element={<PromotionStatsPage />} />
      </Routes>
    </MemoryRouter>,
    { promotions: PL },
  );
}

it('offers the groupings in the language of the panel', async () => {
  open([]);
  const options = await screen.findAllByRole('option');
  expect(options.map((option) => option.textContent)).toEqual(['Klient', 'Grupa klientów', 'Organizacja', 'Kanał sprzedaży']);
});

it('names each bar, and two bars without a name stay two (issue #4004)', async () => {
  open([
    { key: 'a', label: 'Anna Nowak', uses: 1, discount: 1 },
    { key: 'b', unnamed: 'no_access', uses: 1, discount: 2 },
    { key: 'c', unnamed: 'no_access', uses: 1, discount: 3 },
    { key: 'd', unnamed: 'deleted', uses: 1, discount: 4 },
    // No name came: the id, as before.
    { key: 'e', uses: 1, discount: 5 },
    { key: null, uses: 1, discount: 6 },
  ]);
  fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'customer' } });
  await waitFor(() =>
    expect(chart.bars).toEqual([
      ['Anna Nowak', 1],
      ['Brak dostępu', 2],
      ['Brak dostępu', 3],
      ['Usunięty klient', 4],
      ['e', 5],
      ['—', 6],
    ]),
  );
});
