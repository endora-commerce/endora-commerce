import { expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/** Issue #3882 — the choices were written in English in the page, whatever the panel's language. */

vi.mock('@endora-commerce/admin-kit/components', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>('@endora-commerce/admin-kit/components')),
  EChart: () => null,
}));
vi.mock('../../../../packages/modules/promotions/src/admin/api/promotions-client', () => ({
  promotionsClient: { stats: () => Promise.resolve({ totalUses: 1, totalDiscount: 5, currency: 'PLN', groupBy: null, breakdown: [] }) },
}));

const { PromotionStatsPage } = await import('../../../../packages/modules/promotions/src/admin/pages/PromotionStatsPage');

const PL = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/modules/promotions/i18n/pl.json'), 'utf8')) as Record<
  string,
  string
>;

it('offers the groupings in the language of the panel', async () => {
  renderWithI18n(
    <MemoryRouter initialEntries={['/promotions/p1/stats']}>
      <Routes>
        <Route path="/promotions/:id/stats" element={<PromotionStatsPage />} />
      </Routes>
    </MemoryRouter>,
    { promotions: PL },
  );
  const options = await screen.findAllByRole('option');
  expect(options.map((option) => option.textContent)).toEqual(['Klient', 'Grupa klientów', 'Organizacja', 'Kanał sprzedaży']);
});
